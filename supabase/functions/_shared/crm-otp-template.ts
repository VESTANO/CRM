export const crmOtpSenderId = "1054100127779830";
export const crmOtpTemplateName = "vestano_otp";
export const crmOtpLanguage = "en";
export const crmOtpApiVersion = "v27.0";

export function crmOtpMessage(phone: string, otp: string) {
  return {
    messaging_product: "whatsapp", recipient_type: "individual", to: phone.slice(1), type: "template",
    template: { name: crmOtpTemplateName, language: { code: crmOtpLanguage }, components: [
      { type: "body", parameters: [{ type: "text", text: otp }] },
      { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: otp }] },
    ] },
  };
}
