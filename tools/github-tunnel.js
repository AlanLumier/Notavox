// 本地 CONNECT 隧道：系统 DNS 把 github.com 解析到不可达节点时，改由已验证的边缘 IP 或指定 DNS 解析后直连
// 用法：node tools/github-tunnel.js    （端口 TUNNEL_PORT，默认 8877）
// 配合：git -c http.proxy=http://127.0.0.1:8877 push origin main
const net = require('net');
const dns = require('dns');

const LISTEN_PORT = Number(process.env.TUNNEL_PORT || 8877);
const CONNECT_TIMEOUT_MS = 4000;

// 这些主机优先使用已验证可用的边缘 IP：被污染的解析结果会把 POST 打到错误节点并直接断开
// 若某个 IP 能建连但握手被卡住，用 TUNNEL_IP=其他IP 启动即可切换
const PREFERRED_IP = process.env.TUNNEL_IP || '';
const HOST_OVERRIDES = {
  'github.com': (PREFERRED_IP ? [PREFERRED_IP] : []).concat([
    '20.247.166.64', '20.27.177.113', '20.205.243.166', '140.82.112.3', '140.82.113.3', '4.237.22.38'
  ]),
};

const resolver = new dns.Resolver();
resolver.setServers(['223.5.5.5', '223.6.6.6', '8.8.8.8']);

function resolveHost(host) {
  if (net.isIP(host)) return Promise.resolve([host]);

  const overrides = HOST_OVERRIDES[host];
  if (overrides) return Promise.resolve(overrides);

  return new Promise((resolve, reject) => {
    resolver.resolve4(host, (err, addresses) => {
      if (err || !addresses || addresses.length === 0) {
        reject(err || new Error('no A record'));
        return;
      }
      resolve(addresses);
    });
  });
}

function tryConnect(address, port, timeoutMs = CONNECT_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, address);
    const onError = (err) => {
      socket.destroy();
      reject(err);
    };
    socket.setTimeout(timeoutMs, () => onError(new Error('connect timeout')));
    socket.once('error', onError);
    socket.once('connect', () => {
      socket.setTimeout(0);
      socket.removeListener('error', onError);
      resolve(socket);
    });
  });
}

async function connectUpstream(host, port) {
  const addresses = await resolveHost(host);
  let lastError;
  for (const address of addresses) {
    try {
      return await tryConnect(address, port);
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError || new Error('no reachable address');
}

const server = net.createServer((client) => {
  client.once('data', async (chunk) => {
    const header = chunk.toString('latin1');
    const headerEnd = header.indexOf('\r\n\r\n');
    const match = /^CONNECT\s+([^:\s]+):(\d+)/i.exec(header);

    if (headerEnd === -1 || !match) {
      client.end('HTTP/1.1 400 Bad Request\r\n\r\n');
      return;
    }

    const [, host, portText] = match;
    let upstream;
    try {
      upstream = await connectUpstream(host, Number(portText));
    } catch (err) {
      console.error(`connect failed ${host}: ${err.message}`);
      client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
      return;
    }

    client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    const rest = chunk.subarray(headerEnd + 4);
    if (rest.length > 0) upstream.write(rest);
    client.pipe(upstream);
    upstream.pipe(client);

    upstream.on('error', (err) => {
      console.error(`upstream ${host} error: ${err.code || err.message}`);
      client.destroy();
    });
    client.on('error', () => upstream.destroy());
  });
});

server.listen(LISTEN_PORT, '127.0.0.1', () => {
  console.log(`tunnel ready 127.0.0.1:${LISTEN_PORT} (dns: ${resolver.getServers().join(', ')})`);
});
