// Pre-deploy gate: verifies the mail transport and exits non-zero on failure,
// so a broken SMTP/Resend setup fails the pipeline instead of the first user.
//
//   npm run check:mail
//
// Reads the same env vars as the server (.env locally, or your CI secrets).
import { mailReady, mailStatus, transporter } from "../utils/emailConfig.js";

const ok = await mailReady;

console.log(JSON.stringify(mailStatus, null, 2));
transporter.close();
process.exit(ok ? 0 : 1);
