import { expect, it, vi } from 'vitest';
import { baixarImagemBling } from '../src/integrations/bling-image.js';

const png = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0);

it('guarda apenas imagens da CDN conhecida e envia o link assinado sem redirecionar', async () => {
  const fonte = 'https://orgbling.s3.amazonaws.com/produto.png?assinatura=exemplo';
  const fetcher = vi.fn<typeof fetch>(async () => new Response(png));
  await expect(baixarImagemBling(fonte, fetcher)).resolves.toMatchObject({ extensao: 'png' });
  expect(fetcher).toHaveBeenCalledWith(new URL(fonte), expect.objectContaining({ redirect: 'error' }));
});

it('rejeita endereços inesperados e arquivos que fingem ser uma foto', async () => {
  const fetcher = vi.fn<typeof fetch>(async () => new Response('<svg>teste</svg>', {
    headers: { 'Content-Type': 'image/jpeg' },
  }));
  await expect(baixarImagemBling('https://example.test/imagem.png', fetcher)).rejects.toThrow('Origem');
  expect(fetcher).not.toHaveBeenCalled();
  await expect(baixarImagemBling('https://orgbling.s3.amazonaws.com/nao-foto.jpg', fetcher)).rejects.toThrow('Formato');
});
