import nodemailer from "nodemailer";
import dotenv from 'dotenv';
dotenv.config();

export const transporter = nodemailer.createTransport({
	pool: true,
	host: "smtp.hostinger.com",
	port: 465,
		auth: {
		user: process.env.SMTP_USER,
		pass: process.env.SMTP_PASSWORD,
	},
	secure: true,
	tls: {
		rejectUnauthorized: false,
	},
	connectionTimeout: 10000, // 10 seconds
	socketTimeout: 10000, // 10 seconds
});

export const verifyTransporter = async (retries = 3, delay = 5000) => {
	for (let attempt = 1; attempt <= retries; attempt++) {
		try {
			await transporter.verify();
			console.log("Transporter Verified");
			return true;
		} catch (error) {
			console.error(
				`Transporter verification failed on attempt ${attempt}`,
				error instanceof Error && error.message,
			);

			if (attempt < retries) {
				console.log(`Retrying in ${delay / 1000} seconds...`);
				await new Promise((resolve) => setTimeout(resolve, delay));
			}
		}
	}

	// Never exit the process: on a serverless platform that kills the whole
	// function. Mail failures are reported per request by nodemailer instead.
	console.error("All attempts to verify transporter failed. Mail will be retried on send.");
	return false;
};
