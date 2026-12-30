import { NavLink } from "react-router-dom";

export default function WhatsAppTestTabs() {
  return <nav className="nav nav-pills gap-2 mb-4" aria-label="WhatsApp tests">
    <NavLink className="nav-link" to="/otp-check" end>OTP Check</NavLink>
    <NavLink className="nav-link" to="/payment-receipt-test" end>Payment Receipt Test</NavLink>
  </nav>;
}
