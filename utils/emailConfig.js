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

console.log(
	`Mail transport: ${useResend ? `Resend HTTP API (from ${RESEND_FROM})` : `SMTP ${SMTP_HOST}:${SMTP_PORT}`}`,
);

export const transporter = {
	sendMail: useResend ? sendViaResend : sendViaSmtp,

	async verify() {
		if (useResend) {
			console.log("Mail configured via Resend HTTP API");
			return true;
		}

		try {
			await primary.verify();
			console.log("Transporter Verified");
			return true;
		} catch (error) {
			// Never exit the process: on a serverless platform that kills the
			// whole function. Failures are reported per send instead.
			console.error(
				"Transporter verification failed:",
				error instanceof Error ? error.message : error,
			);
			return false;
		}
	},

	close() {
		primary.close();
		fallback?.close();
	},
};

export const verifyTransporter = async (retries = 3, delay = 5000) => {
	for (let attempt = 1; attempt <= retries; attempt++) {
		if (await transporter.verify()) return true;

		if (attempt < retries) {
			console.log(`Retrying in ${delay / 1000} seconds...`);
			await new Promise((resolve) => setTimeout(resolve, delay));
		}
	}

	console.error("All attempts to verify transporter failed. Mail will be retried on send.");
	return false;
};
