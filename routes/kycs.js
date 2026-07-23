import express from "express";
import { User } from "../models/user.js";
import { Kyc, validateKyc } from "../models/kyc.js";

import multer from "multer";
import { v2 as cloudinary } from "cloudinary";
import { CloudinaryStorage } from "multer-storage-cloudinary";
import { kycRejected, kycRequested, welcomeMail } from "../utils/mailer.js";

// Configure Cloudinary
cloudinary.config({
	cloud_name: process.env.CLOUD_NAME,
	api_key: process.env.CLOUD_API_KEY,
	api_secret: process.env.CLOUD_API_SECRET,
});

// Configure Multer with Cloudinary storage
const storage = new CloudinaryStorage({
	cloudinary: cloudinary,
	params: {
		folder: "traders",
		allowed_formats: ["jpg", "jpeg", "png", "gif"],
		transformation: [{ width: 500, height: 500, crop: "limit" }],
	},
});

const MAX_FILE_SIZE = 5 * 1024 * 1024;

export const upload = multer({ storage: storage, limits: { fileSize: MAX_FILE_SIZE, files: 2 } });

const router = express.Router();

const uploadDocuments = upload.fields([
	{ name: "documentFront", maxCount: 1 },
	{ name: "documentBack", maxCount: 1 },
]);

// Multer and Cloudinary failures otherwise fall through to Express' default
// error handler, which answers with an HTML page. The client then either fails
// to parse it or - when the host cuts the connection first - sees nothing but a
// generic network error.
function handleUpload(req, res, next) {
	uploadDocuments(req, res, (err) => {
		if (!err) return next();

		console.error("KYC upload failed:", err);

		if (err.code === "LIMIT_FILE_SIZE") {
			return res.status(413).send({ message: "Each document must be smaller than 5MB." });
		}

		return res.status(400).send({
			message: "We couldn't upload your documents. Please try again with clear JPG or PNG photos.",
		});
	});
}

// getting all kycs
router.get("/", async (req, res) => {
	try {
		const kycs = await Kyc.find().sort({ _id: -1 });
		res.send(kycs);
	} catch (x) {
		return res.status(500).send({ message: "Something Went Wrong..." });
	}
});

// getting a kyc
router.get("/:id", async (req, res) => {
	const { id } = req.params;
	try {
		const kyc = await Kyc.findById(id);
		if (!kyc) return res.status(404).send({ message: "Kyc not found..." });
		res.send(kyc);
	} catch (e) {
		console.error(e);
		res.status(500).send({ message: "Something Went Wrong..." });
	}
});

//Create KYC
router.post("/", handleUpload, async (req, res) => {
	// Everything stays inside the try: an await that rejects outside one takes
	// the whole process down with an unhandled rejection, and the client only
	// sees the connection drop.
	try {
		const { name, email, documentNumber, documentExpDate } = req.body;
		const { error } = validateKyc({ name, email, documentNumber, documentExpDate });

		if (error) return res.status(400).send({ message: error.details[0].message });

		const user = await User.findOne({ email });
		if (!user) return res.status(400).send({ message: "user not found." });

		// The same document may not be claimed by two different accounts
		const claimedElsewhere = await Kyc.findOne({ documentNumber, email: { $ne: email } });
		if (claimedElsewhere) {
			return res.status(400).send({ message: "This document number is already registered." });
		}

		// Get uploaded file URLs
		const files = req.files;
		const documentFront = files?.documentFront?.[0]?.path || "";
		const documentBack = files?.documentBack?.[0]?.path || "";

		// Resubmissions (rejected KYC, or a retry after a submission that failed
		// part-way) reuse the existing record rather than being rejected as
		// duplicates, which used to lock the user out of verification for good.
		const existingKyc = await Kyc.findOne({ email });
		if (existingKyc && existingKyc.status === true) {
			return res.status(400).send({ message: "Your identity has already been verified." });
		}

		const kyc = existingKyc || new Kyc({ email });
		kyc.name = name;
		kyc.documentNumber = documentNumber;
		kyc.documentExpDate = documentExpDate;
		if (documentFront) kyc.documentFront = documentFront;
		if (documentBack) kyc.documentBack = documentBack;
		kyc.status = false;

		user.kycStatus = "pending";

		await Promise.all([user.save(), kyc.save()]);

		res.send({ message: "Kyc submitted successfully" });

		// Best effort: the documents are already stored, so an SMTP outage must
		// not report a failure the user then retries.
		kycRequested(user.email, user.fullName).catch((e) => console.error("KYC request mail failed:", e));
	} catch (e) {
		console.error(e);
		res.status(500).send({ message: "Something went wrong." });
	}
});

// approving a kyc
router.put("/", async (req, res) => {
	const { email, kyc, kycStatus } = req.body;

	try {
		const user = await User.findOne({ email });
		const userKyc = await Kyc.findOne({ $or: [{ email }, { kyc }] });

		if (!user) return res.status(404).send({ message: "User not found..." });
		if (!userKyc) return res.status(404).send({ message: "KYC not found..." });

		// ✅ Approve/Reject KYC
		userKyc.status = kycStatus;

		// ✅ Update user fields from KYC
		user.idVerified = kycStatus;
		user.kycStatus = kycStatus ? "approved" : "rejected";

		if (kycStatus) {
			user.documentNumber = userKyc.documentNumber;
			user.documentExpDate = userKyc.documentExpDate;
			user.documentFront = userKyc.documentFront;
			user.documentBack = userKyc.documentBack;
			await welcomeMail(user.email, user.fullName);
		} else {
			await kycRejected(user.email, user.fullName);
		}

		await Promise.all([user.save(), userKyc.save()]);

		res.send({ message: "KYC approved and user updated successfully." });
	} catch (e) {
		console.error(e);
		res.status(500).send({ message: "Something went wrong." });
	}
});

export default router;
