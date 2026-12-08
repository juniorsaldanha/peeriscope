// Pure logic behind the network tools: server lists, error texts and NAT classification.

/** Splits "turns:host:443?transport=tcp". Throws an Error fit for the user. */
export function parseServer(url) {
  const m = url.trim().match(/^(stuns?|turns?):(?:\/\/)?(\[[0-9a-f:.]+\]|[^:?/\s[\]]+)(?::(\d{1,5}))?(?:\?transport=(udp|tcp))?$/i);
  if (!m || Number(m[3] ?? 1) > 65_535 || Number(m[3] ?? 1) < 1) throw new Error(`"${url.trim()}" is not a server address. Use for example turn:turn.example.com:3478?transport=udp`);
  const scheme = m[1].toLowerCase();
  const secure = scheme.endsWith('s');
  return { scheme, host: m[2], port: Number(m[3] ?? (secure ? 5349 : 3478)), transport: scheme.startsWith('turn') ? (m[4]?.toLowerCase() ?? (secure ? 'tcp' : 'udp')) : secure ? 'tcp' : 'udp', turn: scheme.startsWith('turn') };
}
export const serverUrl = (s) => `${s.scheme}:${s.host}:${s.port}${s.turn ? `?transport=${s.transport}` : ''}`;

/** The ports firewalls most often allow, and the ones TURN servers most often use. */
export function commonPorts(host, withTurn) {
  const stun = [3478, 19302].map((port) => ({ scheme: 'stun', host, port, transport: 'udp', turn: false }));
  const turn = [['turn', 3478, 'udp'], ['turn', 3478, 'tcp'], ['turns', 5349, 'tcp'], ['turns', 443, 'tcp'], ['turn', 443, 'udp'], ['turn', 443, 'tcp'], ['turn', 80, 'udp'], ['turn', 80, 'tcp']]
    .map(([scheme, port, transport]) => ({ scheme, host, port, transport, turn: true }));
  return [...stun, ...(withTurn ? turn : [])].map(serverUrl);
}

/** Private, carrier-grade NAT, loopback and link-local IPv4 ranges. */
export const isPrivateV4 = (ip) => /^(10|127)\.|^169\.254\.|^192\.168\.|^172\.(1[6-9]|2\d|3[01])\.|^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip);

export function explainError(code, text = '') {
  const known = {
    300: 'The server asks to use another server.', 400: 'The server rejected the request as malformed.', 401: 'Wrong username or password, or the credentials have expired.',
    403: 'The server forbids this request.', 437: 'The server lost track of the allocation.', 438: 'The credentials have expired.', 441: 'The credentials do not match the allocation.',
    442: 'The server does not support this transport.', 486: 'This user has too many allocations open.', 508: 'The server has no free relay ports.',
    701: 'No answer. The port is closed or blocked, the host name is wrong, or (for TLS) the certificate is not trusted.',
  };
  return known[code] ?? `Error ${code}${text ? `: ${text}` : ''}`;
}

/**
 * @param r.answered  number of STUN servers that returned a public IPv4 address
 * @param r.silent    true if the servers did not answer at all
 * @param r.mapped    distinct public "ip:port" seen for one local socket, by two different servers
 * @param r.stranger  did a packet get in from an address never contacted? null = not tested
 * @param r.samePeer  did a packet get in from a contacted address but another port? null = not tested
 */
export function classifyNat({ answered, silent, mapped, stranger, samePeer }) {
  if (mapped.length >= 2) {
    return { type: 'symmetric', title: 'Symmetric NAT', level: 'serious', text: 'Your router uses a different public port for every destination, so other peers cannot predict where to reach you. Direct connections only work with peers behind open or lenient NATs. Plan on a TURN server.' };
  }
  if (!answered) {
    return silent
      ? { type: 'blocked', title: 'UDP looks blocked', level: 'critical', text: 'No STUN server answered over UDP. WebRTC will need TURN over TCP or TLS, ideally on port 443.' }
      : { type: 'open', title: 'No NAT found', level: 'good', text: 'The servers answered without reporting a different public address, which is typical of a public IP. A firewall may still filter incoming packets.' };
  }
  if (answered < 2) return { type: 'unknown', title: 'Not enough answers', level: 'warning', text: 'Two STUN servers on different addresses must answer to tell a cone NAT from a symmetric one. Check the second server and try again.' };
  if (stranger) return { type: 'full-cone', title: 'Full cone NAT', level: 'good', text: 'Once a port is open, anyone can send to it. Direct connections work with nearly every peer.' };
  if (stranger === null) return { type: 'cone', title: 'Cone NAT, exact kind unknown', level: 'good', text: 'Your public port stays the same for every destination, so direct connections usually work. Add a TURN server to find out which kind of cone it is.' };
  if (samePeer) return { type: 'address-restricted', title: 'Address-restricted cone NAT', level: 'good', text: 'Only hosts you have contacted can send to you, from any of their ports. Direct connections work with most peers, symmetric NATs included.' };
  if (samePeer === null) return { type: 'cone', title: 'Restricted cone NAT', level: 'good', text: 'Only hosts you have contacted can send to you. The check that separates address-restricted from port-restricted could not run.' };
  return { type: 'port-restricted', title: 'Port-restricted cone NAT', level: 'warning', text: 'Only the exact address and port you have contacted can send to you. Direct connections work with other cone NATs, but not with symmetric ones; those calls need TURN.' };
}
