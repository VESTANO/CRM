export function receiptPhone(value = "") {
  let digits = value.trim().replace(/[\s()-]/g, "");
  if (digits.startsWith("+")) digits = digits.slice(1);
  else if (digits.startsWith("00")) digits = digits.slice(2);
  if (/^0[6-9]\d{9}$/.test(digits)) digits = digits.slice(1);
  if (/^[6-9]\d{9}$/.test(digits)) digits = `91${digits}`;
  return /^91[6-9]\d{9}$/.test(digits) ? `+${digits}` : "";
}

export function receiptAmount(value) {
  const amount = Number(value);
  return value !== "" && Number.isFinite(amount) && amount > 0
    ? new Intl.NumberFormat("en-IN", { minimumFractionDigits: amount % 1 ? 2 : 0, maximumFractionDigits: 2 }).format(amount) : "0";
}

export function receiptDate(value = "") {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value) && !value.startsWith("0000-") ? new Date(`${value}T00:00:00Z`) : null;
  return date && Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? value.split("-").reverse().join("/") : "DD/MM/YYYY";
}

export function receiptPreview(form) {
  const name = form.customerName.replace(/\s+/g, " ").trim() || "Customer name";
  return `Dear ${name},\n\nWe have successfully received your payment of ₹${receiptAmount(form.amount)}.\n\nReceipt No: ${form.receiptNumber.trim() || "Receipt number"}\nPayment Date: ${receiptDate(form.paymentDate)}\n\nThank you for your payment.\n\nVestano Finance`;
}
