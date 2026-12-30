import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { otpCheckApi } from "../services/api.js";
import WhatsAppTestTabs from "../components/WhatsAppTestTabs.jsx";

function normalizePhone(value) {
  const digits = value.trim().replace(/[\s()-]/g, "");
  return /^\d{10}$/.test(digits) ? `+91${digits}` : digits;
}

export default function OtpCheck() {
  const [phone, setPhone] = useState("+91");
  const [code, setCode] = useState("");
  const [challengeId, setChallengeId] = useState("");
  const [sentTo, setSentTo] = useState("");
  const [sending, setSending] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [verified, setVerified] = useState(false);
  const [locked, setLocked] = useState(false);
  const [ready, setReady] = useState(false);
  const [setupMessage, setSetupMessage] = useState("Checking WhatsApp sender…");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [expiresAt, setExpiresAt] = useState(0);
  const [resendAt, setResendAt] = useState(0);
  const [now, setNow] = useState(Date.now());
  const expiresIn = Math.max(0, Math.ceil((expiresAt - now) / 1000));
  const resendIn = Math.max(0, Math.ceil((resendAt - now) / 1000));

  useEffect(() => {
    let active = true;
    otpCheckApi.status().then(({ data }) => {
      if (!active) return;
      setReady(data.ready === true);
      setSetupMessage(data.ready ? "" : "Add WHATSAPP_ACCESS_TOKEN to the CRM Edge Function secrets to enable sending.");
    }).catch((requestError) => {
      if (!active) return;
      setReady(false);
      setSetupMessage(requestError.response?.data?.detail === "Open a store before accessing its business data."
        ? "Open a store from Stores & access before testing WhatsApp."
        : "The OTP sender is unavailable. Check the CRM connection and backend status.");
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if ((!expiresAt || now >= expiresAt) && (!resendAt || now >= resendAt)) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [expiresAt, resendAt, now]);

  async function sendOtp(event) {
    event.preventDefault();
    if (sending || !ready || resendIn) return;
    setNotice("");
    setError("");
    const normalized = normalizePhone(phone);
    if (!/^\+[1-9]\d{7,14}$/.test(normalized)) {
      setError("Enter a phone number with country code, for example +919876543210.");
      return;
    }
    setSending(true);
    setChallengeId("");
    setCode("");
    setVerified(false);
    setLocked(false);
    try {
      const { data } = await otpCheckApi.send(normalized);
      setChallengeId(data.challengeId);
      setSentTo(normalized);
      const current = Date.now();
      setNow(current);
      setExpiresAt(current + (data.expiresInSeconds || 300) * 1000);
      setResendAt(current + (data.resendAfterSeconds || 60) * 1000);
      setNotice("Meta accepted the OTP request. Check WhatsApp, then enter the code below to confirm receipt.");
    } catch (requestError) {
      setError(requestError.response?.data?.detail || "OTP could not be sent. Check the CRM connection and try again.");
    } finally {
      setSending(false);
    }
  }

  async function verifyOtp(event) {
    event.preventDefault();
    if (!challengeId || !/^\d{6}$/.test(code) || verifying || locked || verified || !expiresIn) return;
    setError("");
    setNotice("");
    setVerifying(true);
    try {
      await otpCheckApi.verify(challengeId, code);
      setVerified(true);
      setCode("");
      setNotice("OTP verified. This code cannot be used again.");
    } catch (requestError) {
      const status = requestError.response?.status;
      if (status === 429 || status === 409) setLocked(true);
      if (status === 410) setExpiresAt(0);
      setError(requestError.response?.data?.detail || "Could not verify the code. Try again.");
    } finally {
      setVerifying(false);
    }
  }

  return <div>
    <nav aria-label="breadcrumb" className="mb-3"><ol className="breadcrumb mb-0"><li className="breadcrumb-item"><Link to="/dashboard">Dashboard</Link></li><li className="breadcrumb-item active" aria-current="page">OTP Check</li></ol></nav>
    <div className="page-header mb-4"><div><div className="eyebrow">Meta WhatsApp</div><h1 className="h2 mb-2">OTP Check</h1><p className="text-secondary mb-0">Send a code to a number you can access, then verify it here.</p></div></div>
    <WhatsAppTestTabs />
    <section className="panel" style={{ maxWidth: "34rem" }} aria-labelledby="otp-check-heading">
      <h2 className="h5 mb-3" id="otp-check-heading">Send a test OTP</h2>
      {setupMessage && <div className="alert alert-warning" role="status">{setupMessage}</div>}
      <form onSubmit={sendOtp}>
        <label className="form-label" htmlFor="otp-check-phone">WhatsApp number</label>
        <input id="otp-check-phone" className="form-control" type="tel" inputMode="tel" autoComplete="tel" placeholder="+919876543210" value={phone} onChange={(event) => { setPhone(event.target.value); setNotice(""); setError(""); }} maxLength={24} required disabled={sending} />
        <div className="form-text">India (+91) is prefilled. You can enter another country code. Use a number you control or have permission to test.</div>
        {error && <div className="alert alert-danger mt-3 mb-0" role="alert">{error}</div>}
        {notice && <div className="alert alert-success mt-3 mb-0" role="status">{notice}</div>}
        <button className="btn btn-primary mt-3" type="submit" disabled={sending || !ready || resendIn > 0}>{sending ? "Sending…" : resendIn ? `Resend in ${resendIn}s` : challengeId ? "Send another OTP" : "Send OTP"}</button>
      </form>

      {challengeId && <form onSubmit={verifyOtp} className="border-top mt-4 pt-4">
        <h3 className="h6 mb-2">Verify the code</h3>
        <p className="text-secondary small">Sent to {sentTo}. {verified ? "Verified." : expiresIn ? `Expires in ${Math.floor(expiresIn / 60)}:${String(expiresIn % 60).padStart(2, "0")}. Three attempts maximum.` : "Expired. Send a new OTP."}</p>
        <label className="form-label" htmlFor="otp-check-code">Six-digit code</label>
        <input id="otp-check-code" className="form-control" type="text" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))} disabled={verified || locked || !expiresIn || verifying} required />
        <button className="btn btn-outline-primary mt-3" type="submit" disabled={verified || locked || !expiresIn || verifying || code.length !== 6}>{verifying ? "Verifying…" : "Verify OTP"}</button>
      </form>}
    </section>
  </div>;
}
