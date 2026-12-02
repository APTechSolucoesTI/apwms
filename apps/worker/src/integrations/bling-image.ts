const CDN_BLING = new Set([
  'orgbling.s3.amazonaws.com',
  'orgbling.s3.sa-east-1.amazonaws.com',
  'orgbling.s3-sa-east-1.amazonaws.com',
]);
const MAX_BYTES = 8 * 1024 * 1024;

export class ImagemBlingInvalida extends Error {}

function extensao(bytes: Buffer): 'jpg' | 'png' | 'gif' | 'webp' | 'avif' {
  if (bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) return 'jpg';
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'png';
  if (['GIF87a', 'GIF89a'].includes(bytes.toString('ascii', 0, 6))) return 'gif';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  if (['ftypavif', 'ftypavis'].includes(bytes.toString('ascii', 4, 12))) return 'avif';
  throw new ImagemBlingInvalida('Formato de imagem não aceito.');
}

export async function baixarImagemBling(origem: string, fetcher: typeof fetch = fetch) {
  const url = URL.parse(origem);
  if (!url || url.protocol !== 'https:' || url.port || url.username || url.password || !CDN_BLING.has(url.hostname)) {
    throw new ImagemBlingInvalida('Origem da foto fora da CDN configurada do Bling.');
  }
  const response = await fetcher(url, {
    redirect: 'error', signal: AbortSignal.timeout(20_000),
    headers: { Accept: 'image/jpeg,image/png,image/gif,image/webp,image/avif' },
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => undefined);
    if (response.status >= 500 || response.status === 429) {
      throw new Error('CDN de fotos indisponível durante o download.');
    }
    throw new ImagemBlingInvalida('A CDN do Bling não disponibilizou esta foto.');
  }
  if (Number(response.headers.get('content-length')) > MAX_BYTES) {
    await response.body.cancel().catch(() => undefined);
    throw new ImagemBlingInvalida('Foto excede 8 MB.');
  }
  const partes: Uint8Array[] = [];
  let total = 0;
  const stream = response.body.getReader();
  try {
    for (;;) {
      const { value, done } = await stream.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BYTES) throw new ImagemBlingInvalida('Foto excede 8 MB.');
      partes.push(value);
    }
  } finally {
    await stream.cancel().catch(() => undefined);
    stream.releaseLock();
  }
  const bytes = Buffer.concat(partes, total);
  return { bytes, extensao: extensao(bytes) };
}
