import { describe, expect, it } from 'vitest';
import { fixarDimensoesZpl, gerarEtiquetaZpl, medidasEtiqueta, renderizarEtiquetas } from './etiquetas';

const modelo = { largura_mm: 60, altura_mm: 35, dpi: 203 as const, simbologia: 'qr' as const };

describe('impressão nativa de etiquetas', () => {
  it('gera ZPL nas medidas do modelo, preserva o identificador e escapa comandos no conteúdo', async () => {
    const zpl = gerarEtiquetaZpl({ id: 'c89dc6a8-014e-4ebb-93a6-49c984633dd2', codigo: 'SKU^XZ', descricao: 'Peça ~JA' }, 'produto', modelo, 3);
    expect(zpl).toContain('^PW480^LL280');
    expect(zpl).toContain('WMS-P:c89dc6a8-014e-4ebb-93a6-49c984633dd2');
    expect(zpl.match(/\^XZ/g)).toHaveLength(1);
    expect(zpl).toContain('^PQ3');
    const [etiqueta] = await renderizarEtiquetas(zpl, modelo);
    expect(etiqueta?.copies).toBe(3);
    const bytes = Uint8Array.from(atob(etiqueta!.png), (n) => n.charCodeAt(0));
    const header = new DataView(bytes.buffer);
    expect([header.getUint32(16), header.getUint32(20)]).toEqual([480, 280]);
  });

  it('aceita a dimensão declarada no ZPL oficial sem alterar seu conteúdo de impressão', () => {
    const zpl = '^XA^PW600^LL300^FO15,15^FDTeste^FS^PQ2^XZ';
    const alta = { ...modelo, dpi: 300 as const };
    expect(medidasEtiqueta(zpl, alta)).toMatchObject({ largura_mm: 50, altura_mm: 25 });
    expect(fixarDimensoesZpl('^XA^FO15,15^FDTeste^FS^PQ2^XZ', alta)).toBe('^XA^PW720^LL420^FO15,15^FDTeste^FS^PQ2^XZ');
    expect(fixarDimensoesZpl(zpl, alta)).toBe(zpl);
  });

  it('gera Code 128 para leitores lineares e rejeita um símbolo que ficaria estreito', async () => {
    const linear = { ...modelo, simbologia: 'code128' as const };
    const item = { id: 'c89dc6a8-014e-4ebb-93a6-49c984633dd2', codigo: 'ND0013-39', descricao: 'Produto' };
    const zpl = gerarEtiquetaZpl(item, 'produto', linear, 2);
    expect(zpl).toContain('^BCN,');
    expect(zpl).toContain('^FD>:ND0013-39^FS');
    expect((await renderizarEtiquetas(zpl, linear))[0]?.copies).toBe(2);
    expect(() => gerarEtiquetaZpl({ ...item, codigo: 'A'.repeat(40) }, 'produto', linear, 1)).toThrow('Code 128');
  });
});
