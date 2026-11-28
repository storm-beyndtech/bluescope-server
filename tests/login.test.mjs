import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import express from "express";
import bcrypt from "bcryptjs";
import nodemailer from "nodemailer";
import { User } from "../models/user.js";

// Isolate external services: these tests never access production data or SMTP.
const originalCreateTransport = nodemailer.createTransport;
nodemailer.createTransport = () => ({ verify: async () => true, close() {} });
const { default: router } = await import("../routes/users.js");
nodemailer.createTransport = originalCreateTransport;

const password = "Synthetic-Test-Password-42";
const accounts = [
	{ _id: "first-account", email: "first@example.com", username: "first",
		password: await bcrypt.hash("Different-Password-71", 4) },
	{ _id: "intended-account", email: "test@example.com", username: "test",
		password: await bcrypt.hash(password, 4) },
];
const originalFindOne = User.findOne;
let lookupCount = 0;
let server;
let url;

before(async () => {
	User.findOne = async (query) => {
		lookupCount++;
		// Emulate Mongoose casting and MongoDB equality/$or matching. An empty
		// branch matches the first account, reproducing the original failure.
		const cast = originalFindOne.call(User, query).cast(User);
		const matches = (account, filter) => Object.entries(filter).every(([key, value]) =>
			key === "$or" ? value.some((branch) => matches(account, branch)) : account[key] === value,
		);
		const account = accounts.find((item) => matches(item, cast));
		return account ? { ...account, toObject: () => ({ ...account }) } : null;
	};
	const app = express();
	app.use(express.json());
	app.use("/users", router);
	server = app.listen(0, "127.0.0.1");
	await new Promise((resolve) => server.once("listening", resolve));
	url = `http://127.0.0.1:${server.address().port}/users/login`;
});

after(async () => {
	User.findOne = originalFindOne;
	await new Promise((resolve) => server.close(resolve));
});

async function login(body) {
	const response = await fetch(url, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});
	return { status: response.status, body: await response.json() };
}

for (const [name, identifiers] of [
	["email only", { email: "test@example.com" }],
	["username only", { username: "test" }],
	["frontend email payload", { email: "test@example.com", username: false }],
	["frontend username payload", { email: false, username: "test" }],
	["whitespace around identifier", { email: " test@example.com " }],
]) {
	test(`correct password selects intended account: ${name}`, async () => {
		const result = await login({ ...identifiers, password });
		assert.equal(result.status, 200);
		assert.equal(result.body.user._id, "intended-account");
		assert.equal(result.body.user.password, undefined);
	});
}

test("wrong password stays rejected", async () => {
	const result = await login({ email: "test@example.com", password: "wrong" });
	assert.equal(result.status, 400);
	assert.equal(result.body.message, "Invalid password");
});

test("unknown identifier cannot match the first account", async () => {
	const result = await login({ email: "unknown@example.com", password });
	assert.equal(result.status, 400);
	assert.equal(result.body.message, "user not found");
});

test("invalid identifiers and passwords are rejected before database access", async () => {
	for (const body of [
		{ password }, { email: false, username: false, password },
		{ email: { $ne: null }, password }, { email: "test@example.com", password: {} },
		{ email: "test@example.com", password: "" },
	]) {
		const before = lookupCount;
		const result = await login(body);
		assert.equal(result.status, 400);
		assert.equal(lookupCount, before);
	}
});
