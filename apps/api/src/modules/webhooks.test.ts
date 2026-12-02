import { createHmac } from 'node:crypto';
import { expect, it } from 'vitest';
import { assinaturaBlingValida } from './webhooks.js';

it('exige assinatura no formato oficial sobre os bytes recebidos', () => {
  const raw = Buffer.from('{"nome":"Válvula", "event":"product.updated"}');
  const secret = 'segredo local de teste';
  const header = 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex');
  expect(assinaturaBlingValida(header, raw, secret)).toBe(true);
  expect(assinaturaBlingValida(header.slice(7), raw, secret)).toBe(false);
  expect(assinaturaBlingValida(header, Buffer.from(JSON.stringify(JSON.parse(raw.toString()))), secret)).toBe(false);
  expect(assinaturaBlingValida(header, raw, '')).toBe(false);
  expect(assinaturaBlingValida(undefined, raw, secret)).toBe(false);
});
