/**
 * How a system checks that a call came from ChurnGrid (FR-128). The console shows these, and a test runs both against a
 * real signature, so what somebody copies is what was tested.
 */
export const GENUINE = {
  python: `import hashlib, hmac, re, time

def is_genuine(secret, headers, body):
    """Whether this call came from ChurnGrid in the last five minutes. body is bytes."""
    headers = {name.lower(): value for name, value in headers.items()}
    timestamp = headers.get("churngrid-timestamp", "")
    if not re.fullmatch("[0-9]{1,12}", timestamp) or abs(time.time() - int(timestamp)) > 300:
        return False
    message = timestamp.encode() + b"." + body
    expected = hmac.new(secret.encode(), message, hashlib.sha256).hexdigest()
    given = headers.get("churngrid-signature", "")
    return hmac.compare_digest(expected.encode(), given.encode())
`,
  js: `import { createHmac, timingSafeEqual } from "node:crypto";

// Whether this call came from ChurnGrid in the last five minutes
export function isGenuine(secret, headers, body) {
  const all = new Headers(headers);
  const timestamp = all.get("churngrid-timestamp") ?? "";
  if (!(Math.abs(Date.now() / 1000 - Number(timestamp)) <= 300)) return false;
  const expected = createHmac("sha256", secret).update(\`\${timestamp}.\${body}\`).digest();
  const given = Buffer.from(all.get("churngrid-signature") ?? "", "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}
`,
} as const;
