import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { crmOtpApiVersion, crmOtpMessage, crmOtpSenderId } from "../../supabase/functions/_shared/crm-otp-template.ts";

const migration = readFileSync(new URL("../../supabase/migrations/202612290001_otp_check_cooldown.sql", import.meta.url), "utf8");
const actor = "11111111-1111-4111-8111-111111111111";
const otherActor = "22222222-2222-4222-8222-222222222222";
const store = "33333333-3333-4333-8333-333333333333";
const otherStore = "44444444-4444-4444-8444-444444444444";
const phoneA = "a".repeat(64);
const phoneB = "b".repeat(64);
const codeA = "c".repeat(64);
const codeB = "d".repeat(64);
const challengeA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const challengeB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

test("CRM authentication template sends the same OTP in its body and copy button", () => {
  assert.equal(`https://graph.facebook.com/${crmOtpApiVersion}/${crmOtpSenderId}/messages`, "https://graph.facebook.com/v27.0/1054100127779830/messages");
  const message = crmOtpMessage("+919876543210", "123456");
  assert.equal(message.to, "919876543210");
  assert.equal(message.template.name, "vestano_otp");
  assert.equal(message.template.language.code, "en");
  assert.deepEqual(message.template.components, [
    { type: "body", parameters: [{ type: "text", text: "123456" }] },
    { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: "123456" }] },
  ]);
});

test("OTP claims serialize cooldown and enforce three attempts, expiry and one use", async () => {
  const db = new PGlite();
  try {
    await db.exec("create role anon; create role authenticated; create role service_role bypassrls;");
    await db.exec(migration);
    await db.exec("set role authenticated;");
    await assert.rejects(db.query("select public.crm_otp_check_ready()"), /permission denied/);
    await assert.rejects(db.query("select id from public.crm_otp_check_claims"), /permission denied/);
    await db.exec("reset role;");
    await db.exec("set role service_role;");
    const scalar = async (sql, params) => (await db.query(sql, params)).rows[0].value;
    assert.equal(await scalar("select public.crm_otp_check_ready() as value"), true);
    const claim = (id, user, phone, hash) => scalar(
      "select public.crm_create_otp_check($1,$2,$3,$4,$5) as value",
      [id, user, store, phone, hash],
    );
    const verify = (id, user, hash) => scalar(
      "select public.crm_verify_otp_check($1,$2,$3,$4) as value",
      [id, user, store, hash],
    );

    assert.equal(await claim(challengeA, actor, phoneA, codeA), true);
    assert.equal(await claim("cccccccc-cccc-4ccc-8ccc-cccccccccccc", otherActor, phoneA, codeA), false);
    assert.equal(await claim("dddddddd-dddd-4ddd-8ddd-dddddddddddd", actor, phoneB, codeA), false);
    assert.equal(await verify(challengeA, actor, codeA), "not_found", "Meta must accept before verification");
    assert.equal(await scalar("select public.crm_accept_otp_check($1,$2) as value", [challengeA, actor]), true);
    assert.equal(await verify(challengeA, otherActor, codeA), "not_found");
    assert.equal(await scalar("select public.crm_verify_otp_check($1,$2,$3,$4) as value", [challengeA, actor, otherStore, codeA]), "not_found");
    assert.equal(await verify(challengeA, actor, codeB), "invalid");
    assert.equal(await verify(challengeA, actor, codeB), "invalid");
    assert.equal(await verify(challengeA, actor, codeB), "locked");
    assert.equal(await verify(challengeA, actor, codeA), "locked", "The correct code cannot bypass the attempt limit");

    assert.equal(await claim(challengeB, otherActor, phoneB, codeB), true);
    assert.equal(await scalar("select public.crm_accept_otp_check($1,$2) as value", [challengeB, otherActor]), true);
    assert.equal(await verify(challengeB, otherActor, codeB), "verified");
    assert.equal(await verify(challengeB, otherActor, codeB), "already_used");
    await db.query("update public.crm_otp_check_claims set verified_at=null, expires_at=now()-interval '1 second' where id=$1", [challengeB]);
    assert.equal(await verify(challengeB, otherActor, codeB), "expired");
  } finally {
    await db.close();
  }
});
