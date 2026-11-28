import nodemailer from "nodemailer";
import dotenv from "dotenv";
dotenv.config();

const SMTP_HOST = process.env.SMTP_HOST || "smtp.hostinger.com";
const SMTP_PORT = Number(process.env.SMTP_PORT || 465);

// Optional HTTP transport. When both of these are set, mail goes out over
// HTTPS instead of SMTP, which is what you want on a serverless platform.
const RESEND_API_KEY = process.env.RESEND_API_KEY;
const RESEND_FROM = process.env.RESEND_FROM;

// Serverless instances are frozen between requests, so a pooled SMTP socket is
// almost always dead by the time the next request arrives and every send then
// stalls until the socket timeout. One connection per message is the correct
// trade here.
const commonOptions = {
	auth: {
		user: process.env.SMTP_USER,
		pass: process.env.SMTP_PASSWORD,
	},
	tls: {
		rejectUnauthorized: false,
	},
	pool: false,
	connectionTimeout: 8000,
	greetingTimeout: 8000,
	socketTimeout: 15000,
};

const primary = nodemailer.createTransport({
	...commonOptions,
	host: SMTP_HOST,
	port: SMTP_PORT,
	secure: SMTP_PORT === 465,
});

// Some hosts and networks block 465. 587 with STARTTLS is the standard fallback.
const fallback =
	SMTP_PORT === 465
		? nodemailer.createTransport({
				...commonOptions,
				host: SMTP_HOST,
				port: 587,
				secure: false,
			})
		: null;

const CONNECTION_CODES = new Set([
	"ECONNECTION",
	"ETIMEDOUT",
	"ESOCKET",
	"ECONNREFUSED",
	"EDNS",
	"EHOSTUNREACH",
	"ENETUNREACH",
]);

// Only retry when the failure happened while opening the connection, never
// after the message itself was handed over, which would risk a double send.
const failedToConnect = (error) =>
	!error?.responseCode && (CONNECTION_CODES.has(error?.code) || error?.command === "CONN");

const sendViaSmtp = async (mailData) => {
	try {
		return await primary.sendMail(mailData);
	} catch (error) {
		if (!fallback || !failedToConnect(error)) throw error;

		console.warn(
			`SMTP ${SMTP_HOST}:${SMTP_PORT} unreachable (${error.message}), retrying on 587.`,
		);
		return fallback.sendMail(mailData);
	}
};

const asArray = (value) => (Array.isArray(value) ? value : value ? [value] : []);
const address = (value) => (typeof value === "string" ? value : value?.address);

const sendViaResend = async (mailData) => {
	const payload = {
		from: RESEND_FROM,
		to: asArray(mailData.to).map(address).filter(Boolean),
		subject: mailData.subject,
		html: mailData.html,
		text: mailData.text,
	};

	const cc = asArray(mailData.cc).map(address).filter(Boolean);
	const bcc = asArray(mailData.bcc).map(address).filter(Boolean);
	const replyTo = asArray(mailData.replyTo).map(address).filter(Boolean);
	if (cc.length) payload.cc = cc;
	if (bcc.length) payload.bcc = bcc;
	if (replyTo.length) payload.reply_to = replyTo;

	const response = await fetch("https://api.resend.com/emails", {
		method: "POST",
		headers: {
			Authorization: `Bearer ${RESEND_API_KEY}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify(payload),
	});

	const body = await response.text();
	if (!response.ok) {
		throw new Error(`Resend rejected the message (${response.status}): ${body}`);
	}

	return body ? JSON.parse(body) : {};
};

const useResend = Boolean(RESEND_API_KEY && RESEND_FROM);

// Reported by GET /health so a broken mail setup is visible without waiting for
// a user to trigger an email.
export const mailStatus = {
	transport: useResend ? "resend" : "smtp",
	state: "unverified", // "unverified" | "ok" | "failed"
	checkedAt: null,
	error: null,
};

const checkSmtp = async () => {
	try {
		await primary.verify();
	} catch (error) {
		if (!fallback || !failedToConnect(error)) throw error;

		console.warn(
			`SMTP ${SMTP_HOST}:${SMTP_PORT} unreachable (${error.message}), retrying on 587.`,
		);
		await fallback.verify();
	}
};

const checkResend = async () => {
	const response = await fetch("https://api.resend.com/domains", {
		headers: { Authorization: `Bearer ${RESEND_API_KEY}` },
	});
	if (!response.ok) {
		throw new Error(`Resend rejected the API key (${response.status}): ${await response.text()}`);
	}
};

// Resolves true/false and never throws, so a mail outage cannot take the
// function down the way process.exit() did.
export const verifyMail = async () => {
	try {
		await (useResend ? checkResend() : checkSmtp());

		Object.assign(mailStatus, {
			state: "ok",
			checkedAt: new Date().toISOString(),
			error: null,
		});
		console.log(`Mail verified (${mailStatus.transport})`);
		return true;
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);

		Object.assign(mailStatus, {
			state: "failed",
			checkedAt: new Date().toISOString(),
			error: message,
		});
		console.error(`MAIL VERIFICATION FAILED (${mailStatus.transport}): ${message}`);
		return false;
	}
};

export const transporter = {
	sendMail: useResend ? sendViaResend : sendViaSmtp,
	verify: verifyMail,

	close() {
		primary.close();
		fallback?.close();
	},
};

// One check per function instance, started as soon as this module is loaded.
export const mailReady = verifyMail();

// A serverless instance can be frozen the moment the request that woke it
// finishes, which would leave the check half-done forever. Give it a bounded
// window to complete before the first request is served.
const startupTimeoutMs = Number(process.env.MAIL_VERIFY_TIMEOUT_MS || 2500);

const withTimeout = (promise, ms) => {
	let timer;
	const timeout = new Promise((resolve) => {
		timer = setTimeout(resolve, ms);
	});
	return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
};

if (process.env.VERCEL) {
	await withTimeout(mailReady, startupTimeoutMs);
}
