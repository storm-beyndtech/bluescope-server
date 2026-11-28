import express from "express";
import mongoose from "mongoose";
import http from "http";
import cors from "cors";
import dotenv from "dotenv";
import { mailReady, mailStatus } from "./utils/emailConfig.js";
import usersRoutes from "./routes/users.js";
import transactionsRoutes from "./routes/transactions.js";
import depositsRoutes from "./routes/deposits.js";
import withdrawalsRoutes from "./routes/withdrawals.js";
import utilsRoutes from "./routes/utils.js";
import kycsRoutes from "./routes/kycs.js";
import planRoutes from "./routes/plans.js";

dotenv.config();

const app = express();
const server = http.createServer(app);

// Checking for required ENV variables. Never exit the process: on Vercel the
// module is loaded inside a long-lived function instance, so exiting kills
// every request instead of only failing the misconfigured one.
if (!process.env.JWT_PRIVATE_KEY) {
	console.error("Fatal Error: jwtPrivateKey is required");
}
if (!process.env.MONGODB_URL) {
	console.error("Fatal Error: MONGODB_URL is required");
}

// Connecting to MongoDB. Serverless instances are frozen between requests and
// re-run this module on every cold start, so the connection is cached on the
// global object instead of opening a new pool per invocation.
mongoose.set("strictQuery", false);

let cached = global._mongooseConnection;
if (!cached) cached = global._mongooseConnection = { conn: null, promise: null };

export async function connectDB() {
	if (cached.conn) return cached.conn;

	if (!cached.promise) {
		cached.promise = mongoose
			.connect(process.env.MONGODB_URL, { serverSelectionTimeoutMS: 10000 })
			.then((m) => {
				console.log("Connected to MongoDB...");
				return m;
			})
			.catch((e) => {
				cached.promise = null;
				console.error("Error connecting to MongoDB:", e);
				throw e;
			});
	}

	cached.conn = await cached.promise;
	return cached.conn;
}

// Middlewares
app.use(cors());
app.use(express.json());

// Make sure the database is connected before any API route touches a model.
// `/` stays a dependency-free health check.
app.use("/api", async (req, res, next) => {
	try {
		await connectDB();
		next();
	} catch (e) {
		next(e);
	}
});

app.get("/", (req, res) => {
	res.send("API running 🥳");
});

// Liveness plus the two dependencies that fail silently: the database and
// outbound mail. Returns 503 only once a dependency has actually been checked
// and failed, so a cold start does not report a false alarm.
app.get("/health", (req, res) => {
	const dbState =
		["disconnected", "connected", "connecting", "disconnecting"][
			mongoose.connection.readyState
		] || "unknown";

	const healthy = dbState === "connected" && mailStatus.state !== "failed";

	res.status(healthy ? 200 : 503).send({
		ok: healthy,
		db: dbState,
		mail: {
			transport: mailStatus.transport,
			state: mailStatus.state,
			checkedAt: mailStatus.checkedAt,
		},
	});
});

app.use("/api/users", usersRoutes);
app.use("/api/transactions", transactionsRoutes);
app.use("/api/deposits", depositsRoutes);
app.use("/api/withdrawals", withdrawalsRoutes);
app.use("/api/utils", utilsRoutes);
app.use("/api/kycs", kycsRoutes);
app.use("/api/plans", planRoutes);

// Always answer with JSON. Express' default handler renders an HTML error page,
// which every client here tries to parse as JSON and reports as a useless
// "unexpected token" error instead of the real problem.
app.use((err, req, res, next) => {
	console.error(err);

	if (res.headersSent) return next(err);

	if (err?.type === "entity.too.large" || err?.code === "LIMIT_FILE_SIZE") {
		return res.status(413).send({ message: "The upload is too large." });
	}

	res.status(err?.status || 500).send({ message: "Something went wrong." });
});

// Listening to port. On Vercel the platform owns the socket, so only bind a
// port when the file is run directly (local dev / a traditional host).
const PORT = process.env.PORT || 5000;
if (!process.env.VERCEL) {
	// Locally, block until mail is validated so a bad SMTP setup is the first
	// thing you see. On Vercel the check runs bounded, in the background.
	await mailReady;
	server.listen(PORT, () => console.log(`Listening on port ${PORT}`));
}

export default app;
