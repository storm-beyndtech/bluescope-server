// Read-only diagnosis. Prints counts only, never emails, passwords, or hashes.
// Run with MONGODB_URL available: node scripts/audit-passwords.mjs
import "dotenv/config";
import mongoose from "mongoose";
import { User } from "../models/user.js";

try {
	if (!process.env.MONGODB_URL) throw new Error("MONGODB_URL must be configured");
	await mongoose.connect(process.env.MONGODB_URL, { serverSelectionTimeoutMS: 10000 });
	const counts = await User.aggregate([
		{
			$project: {
				format: {
					$cond: [
						{ $eq: [{ $type: "$password" }, "string"] },
						{
							$cond: [
								{ $regexMatch: { input: "$password", regex: /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/ } },
								"bcrypt",
								"non-bcrypt-string",
							],
						},
						"missing-or-non-string",
					],
				},
			},
		},
		{ $group: { _id: "$format", count: { $sum: 1 } } },
		{ $sort: { _id: 1 } },
	]);
	console.log(JSON.stringify(counts, null, 2));
} catch {
	console.error("Password audit failed. Check database configuration and connectivity; no data was modified.");
	process.exitCode = 1;
} finally {
	await mongoose.disconnect();
}
