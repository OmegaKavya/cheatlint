// Headers whose content the standard fixes, or that only describe the connection.
const USUAL = /^(accept-|access-control-|age$|allow$|alt-svc$|connection$|content-|cross-origin-|date$|expires$|keep-alive$|last-modified$|nel$|origin-|permissions-policy$|pragma$|referrer-policy$|report|set-cookie$|strict-transport|trailer$|transfer-encoding$|upgrade$|vary$|www-authenticate$|x-(powered-by|frame-options|content-type-options|xss-protection|dns-prefetch|download-options|permitted|ua-compatible))/i;

/** From [name, value] pairs, the headers that could hold something about the quiz, or undefined. */
export function ownHeaders(pairs) {
  const own = pairs.filter(([name]) => !USUAL.test(name)).map(([name, value]) => [name.toLowerCase(), value.replace(/^(?:W\/)?"(.*)"$/s, '$1')]);
  return own.length ? Object.fromEntries(own) : undefined;
}
