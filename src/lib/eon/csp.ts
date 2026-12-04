/**
 * Content-Security-Policy for the page shells (/, /wrist, /assurance).
 *
 * Scripts are allowed by hash, not by `'unsafe-inline'`: each inline `<script>`
 * block in the page is hashed (SHA-256, the same bytes the browser sees between
 * the tags) and only those exact blocks may run. A script injected into the
 * page by an attacker has a different hash and does not run. The pages have no
 * inline event-handler attributes (`onclick=`), so hashes cover all of their script.
 *
 * Styles keep `'unsafe-inline'`: the console builds bar meters with `style=`
 * attributes at run time, which a style hash cannot cover.
 */

const SCRIPT_BLOCK = /<script>([\s\S]*?)<\/script>/g;

/** Base64 SHA-256 of one inline script body, as a CSP source expression. */
async function hashSource(body: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
  let binary = "";
  for (const byte of new Uint8Array(digest)) binary += String.fromCharCode(byte);
  return `'sha256-${btoa(binary)}'`;
}

/**
 * The CSP for a page: scripts only from its own inline blocks (by hash), no
 * remote script, no framing. Throws if the page has a `<script` that is not a
 * plain inline `<script>` block, because such a tag would silently fail to run.
 */
export async function pageContentSecurityPolicy(html: string): Promise<string> {
  const blocks = [...html.matchAll(SCRIPT_BLOCK)];
  const opening = html.match(/<script\b/gi)?.length ?? 0;
  if (opening !== blocks.length) throw new Error("A page script is not a plain inline <script> block.");
  const hashes: string[] = [];
  for (const block of blocks) hashes.push(await hashSource(block[1]));
  const scriptSrc = hashes.length > 0 ? hashes.join(" ") : "'none'";
  return [
    "default-src 'self'",
    `script-src ${scriptSrc}`,
    "style-src 'unsafe-inline'",
    "img-src 'self' data:",
    "connect-src 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}
