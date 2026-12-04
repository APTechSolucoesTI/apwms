import { describe, expect, it } from 'vitest';
import { buildFullZplPrint, FullZplError, parseFullZpl } from '../src/modules/full-zpl.js';

function label({ barcode = 'TEST53821', sku = 'SKU_2D1', quantity = 3, title = '10x Pe_C3_A7a de teste' } = {}) {
  return [
    '^XA', '^CI28', '^LH0,0',
    `^FO65,18^BY2^BCN,54,N,N^FD${barcode}^FS`,
    `^FT150,98^A0N,22,22^FD${barcode}^FS`,
    `^FT149,98^A0N,22,22^FD${barcode}^FS`,
    `^FO22,115^A0N,18,18^FB370,2,0,L^FH^FD${title}^FS`,
    '^FO22,150^A0N,18,18^FD^FS',
    `^FO22,170^A0N,18,18^FH^FDSKU: ${sku}^FS`,
    `^PQ${quantity},0,1,Y^XZ`,
  ].join('\r\n');
}

describe('etiquetas de produto do Full', () => {
  it('usa o código impresso e o PQ, com SKU e descrição decodificados', () => {
    const original = label();
    expect(parseFullZpl(original)).toEqual({
      totalQuantity: 3,
      blocks: [{ index: 0, sku: 'SKU-1', description: '10x Peça de teste', barcode: 'TEST53821', quantity: 3, zpl: original }],
    });
  });

  it('mantém os códigos de barras distintos para o mesmo SKU', () => {
    const parsed = parseFullZpl(`\uFEFF${label()}\r\n${label({ barcode: 'TEST53822', quantity: 2 })}\r\n`);
    expect(parsed.totalQuantity).toBe(5);
    expect(parsed.blocks.map(({ index, sku, barcode, quantity }) => [index, sku, barcode, quantity])).toEqual([
      [0, 'SKU-1', 'TEST53821', 3], [1, 'SKU-1', 'TEST53822', 2],
    ]);
  });

  it('interpreta o marcador hexadecimal de cada campo e a seleção de Code 128', () => {
    const zpl = label({ barcode: '>:TEST11011' }).replace('^FH^FDSKU: SKU_2D1', '^FH#^FDSKU: C#2D1');
    expect(parseFullZpl(zpl).blocks[0]).toMatchObject({ sku: 'C-1', barcode: 'TEST11011' });
  });

  it.each([
    '', 'arquivo de texto comum', label().replace('^XZ', ''), label().replace('^PQ3,0,1,Y', ''),
    label({ quantity: 0 }), label({ quantity: 1.5 }), label().replace('SKU:', 'EAN:'),
    label().replace('^BCN,54,N,N', ''), label().replace('^LH0,0', '^CC!'),
    label().replace('^LH0,0', '~JA'), label().replace('^LH0,0', '^JUZ'),
    label().replace('^LH0,0', '^LH0,0\n! U1 getvar "allcv"'),
    label().replace('Pe_C3_A7a', 'Pe_C3a'), label().replace('^PQ3,0,1,Y', '^PQ3,0,1,Y^PQ1'),
  ])('rejeita arquivos incompatíveis ou incompletos', (zpl) => {
    expect(() => parseFullZpl(zpl)).toThrow(FullZplError);
  });

  it('imprime todos os blocos e permite selecionar blocos sem mudar o arquivo lido', () => {
    const first = label();
    const second = label({ barcode: 'TEST53822', quantity: 2 });
    const parsed = parseFullZpl(`${first}\n${second}`);
    expect(buildFullZplPrint(parsed)).toBe(`${first}\n${second}`);
    expect(buildFullZplPrint(parsed, [{ index: 1, quantity: 1 }])).toBe(second.replace('^PQ2', '^PQ1'));
    expect(parsed.blocks[1]?.zpl).toBe(second);
  });

  it('rejeita seleções inválidas e quantidades acima do pedido em uma impressão', () => {
    const parsed = parseFullZpl(label());
    expect(() => buildFullZplPrint(parsed, [])).toThrow(FullZplError);
    expect(() => buildFullZplPrint(parsed, [{ index: 0, quantity: 4 }])).toThrow(FullZplError);
    expect(() => buildFullZplPrint(parsed, [{ index: 1, quantity: 1 }])).toThrow(FullZplError);
    expect(() => buildFullZplPrint(parsed, [{ index: 0, quantity: 1 }, { index: 0, quantity: 1 }])).toThrow(FullZplError);
  });
});
