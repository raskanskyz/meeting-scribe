// Intent: the S3 backend signs with a small hand-written Signature Version 4
// signer (task goal, store-core). Every expected string below is published by
// AWS: the aws4_testsuite folder is AWS's own suite and the S3 cases are typed
// from "Signature Calculations for the Authorization Header" in the S3 docs.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { sha256Hex, signRequest, uriEncode } from "./sigv4.ts";

const suite = path.join(path.dirname(fileURLToPath(import.meta.url)), "testdata", "aws4_testsuite");
const read = (dir, ext) => fs.readFileSync(path.join(suite, dir, `${dir}.${ext}`), "utf8");

/** the suite's request format: request line, "Name:value" lines (a line
 *  starting with a space continues the previous value), blank line, body */
function parseReq(text) {
  const [head, ...bodyParts] = text.split("\n\n");
  const [requestLine, ...lines] = head.split("\n");
  const [method, target] = requestLine.split(" ");
  const headers = [];
  for (const line of lines) {
    if (/^\s/.test(line)) headers[headers.length - 1][1] += `\n${line}`;
    else headers.push([line.slice(0, line.indexOf(":")), line.slice(line.indexOf(":") + 1)]);
  }
  return { method, target, headers, body: bodyParts.join("\n\n") };
}

const SUITE_SECRET = "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY";
const SUITE_TOKEN = "6e86291e8372ff2a2260956d9b8aae1d763fbf315fa00fa31553b73ebf194267";

for (const dir of fs.readdirSync(suite).filter((d) => fs.statSync(path.join(suite, d)).isDirectory())) {
  test(`AWS suite: ${dir}`, () => {
    const req = parseReq(read(dir, "req"));
    const headers = {};
    let host = "";
    let date = "";
    for (const [name, value] of req.headers) {
      const n = name.toLowerCase();
      if (n === "host") host = value;
      else if (n === "x-amz-date") date = value;
      else (headers[name] ??= []).push(value);
    }
    const signed = signRequest({
      method: req.method,
      url: new URL(`https://${host}${req.target}`),
      headers,
      payloadHash: sha256Hex(req.body),
      region: "us-east-1",
      service: "service",
      accessKeyId: "AKIDEXAMPLE",
      secretAccessKey: SUITE_SECRET,
      sessionToken: dir.includes("session-token") ? SUITE_TOKEN : undefined,
      date: new Date(Date.UTC(2015, 7, 30, 12, 36, 0)),
    });
    assert.equal(date, "20150830T123600Z");
    assert.equal(signed.canonicalRequest, read(dir, "creq"));
    assert.equal(signed.stringToSign, read(dir, "sts"));
    assert.equal(signed.headers.authorization, read(dir, "authz"));
  });
}

// https://docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-header-based-auth.html
const S3_SECRET = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY";
const EMPTY_SHA = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const s3Date = new Date(Date.UTC(2013, 4, 24, 0, 0, 0));

const s3Cases = [
  {
    name: "GET Object with a Range header",
    method: "GET",
    url: "https://examplebucket.s3.amazonaws.com/test.txt",
    headers: { Range: "bytes=0-9" },
    payloadHash: EMPTY_SHA,
    canonicalRequest: [
      "GET", "/test.txt", "",
      "host:examplebucket.s3.amazonaws.com", "range:bytes=0-9",
      `x-amz-content-sha256:${EMPTY_SHA}`, "x-amz-date:20130524T000000Z", "",
      "host;range;x-amz-content-sha256;x-amz-date", EMPTY_SHA,
    ].join("\n"),
    stringToSignHash: "7344ae5b7ee6c3e7e6b0fe0640412a37625d1fbfff95c48bbb2dc43964946972",
    signature: "f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
  },
  {
    name: "PUT Object with a $ in the key and a storage class",
    method: "PUT",
    url: "https://examplebucket.s3.amazonaws.com/test%24file.text",
    headers: { Date: "Fri, 24 May 2013 00:00:00 GMT", "x-amz-storage-class": "REDUCED_REDUNDANCY" },
    payloadHash: sha256Hex("Welcome to Amazon S3."),
    canonicalRequest: [
      "PUT", "/test%24file.text", "",
      "date:Fri, 24 May 2013 00:00:00 GMT", "host:examplebucket.s3.amazonaws.com",
      "x-amz-content-sha256:44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072",
      "x-amz-date:20130524T000000Z", "x-amz-storage-class:REDUCED_REDUNDANCY", "",
      "date;host;x-amz-content-sha256;x-amz-date;x-amz-storage-class",
      "44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072",
    ].join("\n"),
    stringToSignHash: "9e0e90d9c76de8fa5b200d8c849cd5b8dc7a3be3951ddb7f6a76b4158342019d",
    signature: "98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd",
  },
  {
    name: "GET Bucket Lifecycle (a query parameter with no value)",
    method: "GET",
    url: "https://examplebucket.s3.amazonaws.com/?lifecycle",
    headers: {},
    payloadHash: EMPTY_SHA,
    canonicalRequest: [
      "GET", "/", "lifecycle=",
      "host:examplebucket.s3.amazonaws.com",
      `x-amz-content-sha256:${EMPTY_SHA}`, "x-amz-date:20130524T000000Z", "",
      "host;x-amz-content-sha256;x-amz-date", EMPTY_SHA,
    ].join("\n"),
    stringToSignHash: "9766c798316ff2757b517bc739a67f6213b4ab36dd5da2f94eaebf79c77395ca",
    signature: "fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543",
  },
  {
    name: "GET Bucket (List Objects) with prefix and max-keys",
    method: "GET",
    url: "https://examplebucket.s3.amazonaws.com/?max-keys=2&prefix=J",
    headers: {},
    payloadHash: EMPTY_SHA,
    canonicalRequest: [
      "GET", "/", "max-keys=2&prefix=J",
      "host:examplebucket.s3.amazonaws.com",
      `x-amz-content-sha256:${EMPTY_SHA}`, "x-amz-date:20130524T000000Z", "",
      "host;x-amz-content-sha256;x-amz-date", EMPTY_SHA,
    ].join("\n"),
    stringToSignHash: "df57d21db20da04d7fa30298dd4488ba3a2b47ca3a489c74750e0f1e7df1b9b7",
    signature: "34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7",
  },
];

for (const c of s3Cases) {
  test(`AWS S3 docs: ${c.name}`, () => {
    const signed = signRequest({
      method: c.method,
      url: new URL(c.url),
      headers: c.headers,
      payloadHash: c.payloadHash,
      region: "us-east-1",
      service: "s3",
      accessKeyId: "AKIAIOSFODNN7EXAMPLE",
      secretAccessKey: S3_SECRET,
      date: s3Date,
      s3: true,
    });
    assert.equal(signed.canonicalRequest, c.canonicalRequest);
    assert.equal(signed.stringToSign.split("\n")[3], c.stringToSignHash);
    assert.equal(signed.signature, c.signature);
    assert.match(signed.headers.authorization, /^AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE\/20130524\/us-east-1\/s3\/aws4_request, SignedHeaders=/);
  });
}

test("uriEncode leaves unreserved characters and encodes the rest, including ! ' ( ) *", () => {
  assert.equal(uriEncode("AZaz09-_.~"), "AZaz09-_.~");
  assert.equal(uriEncode("a b/c+d!'()*"), "a%20b%2Fc%2Bd%21%27%28%29%2A");
  assert.equal(uriEncode("שלום"), "%D7%A9%D7%9C%D7%95%D7%9D");
});
