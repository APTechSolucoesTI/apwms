import { TextDecoder } from 'node:util';

const maxQuantity = 100_000;
const utf8 = new TextDecoder('utf-8', { fatal: true });
const windows1252 = new TextDecoder('windows-1252');
const whitespace = /^[ \t\r\n]*$/;
const unsupportedControl = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u;
const code128 = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$/;
const font = /^A[A-Z0-9]$/;

// RAW printing accepts the product label's drawing commands only. Downloads,
// printer settings, prefix changes, and immediate control commands stay out.
const drawingCommands: Readonly<Record<string, RegExp>> = {
  LH: /^\d{1,5},\d{1,5}$/,
  FO: /^-?\d{1,5},-?\d{1,5}(?:,[012])?$/,
  FT: /^-?\d{1,5},-?\d{1,5}(?:,[012])?$/,
  FB: /^\d{1,5}(?:,-?\d{0,5}){0,2}(?:,[LCRJ]?)?(?:,\d{0,5})?$/,
  FW: /^[NRIB](?:,[012])?$/,
  BY: /^\d{1,2}(?:,\d*(?:\.\d+)?(?:,\d{0,5})?)?$/,
  GB: /^\d{1,5},\d{1,5},\d{1,5}(?:,[BW](?:,[0-8])?)?$/,
  PW: /^\d{1,5}$/,
  LL: /^\d{1,5}$/,
  FR: /^$/,
};

export class FullZplError extends Error {
  override name = 'FullZplError';
}

export interface FullZplBlock {
  readonly index: number;
  readonly sku: string;
  readonly barcode: string;
  readonly description: string;
  readonly quantity: number;
  readonly zpl: string;
}

export interface ParsedFullZpl {
  readonly blocks: readonly FullZplBlock[];
  readonly totalQuantity: number;
}

interface ZplCommand {
  readonly name: string;
  readonly value: string;
  readonly start: number;
}

function readCommands(zpl: string): ZplCommand[] {
  const markers = [...zpl.matchAll(/[\^~]/g)];
  if (!markers.length || !whitespace.test(zpl.slice(0, markers[0]!.index))) {
    throw new FullZplError('Selecione um arquivo ZPL de etiquetas de produtos do Mercado Livre.');
  }

  return markers.map((marker, index) => {
    const start = marker.index;
    const name = zpl.slice(start + 1, start + 3);
    if (marker[0] !== '^' || !/^[A-Z0-9]{2}$/.test(name)) {
      throw new FullZplError('O arquivo contém um comando ZPL incompatível com etiquetas de produtos.');
    }
    const content = zpl.slice(start + 3, markers[index + 1]?.index);
    const value = content.replace(/[ \t\r\n]+$/, '');
    if (/[\r\n\t]/.test(value)) throw new FullZplError('O arquivo contém um campo ZPL incompleto.');
    return { name, value, start };
  });
}

function decodeField(
  value: string,
  hexadecimal: string | undefined,
  decoder: TextDecoder,
): string {
  if (hexadecimal === undefined) return value.trim();

  const bytes: Buffer[] = [];
  let last = 0;
  for (let position = value.indexOf(hexadecimal); position !== -1; position = value.indexOf(hexadecimal, position + 1)) {
    const hex = value.slice(position + 1, position + 3);
    if (!/^[0-9a-f]{2}$/i.test(hex)) continue;
    bytes.push(Buffer.from(value.slice(last, position), 'utf8'), Buffer.from([Number.parseInt(hex, 16)]));
    position += 2;
    last = position + 1;
  }
  bytes.push(Buffer.from(value.slice(last), 'utf8'));
  try {
    return decoder.decode(Buffer.concat(bytes)).trim();
  } catch {
    throw new FullZplError('O arquivo contém texto com codificação incompatível.');
  }
}

function barcodeValue(value: string): string {
  const numericSubset = value.startsWith('>;');
  const explicitSubset = numericSubset || value.startsWith('>:');
  const barcode = explicitSubset ? value.slice(2) : value;
  if (!code128.test(barcode) || (numericSubset && !/^(?:\d{2})+$/.test(barcode))) {
    throw new FullZplError('A etiqueta contém um código de barras incompatível.');
  }
  return barcode;
}

function checkField(value: string, name: string, maxLength: number): void {
  if (value.length > maxLength || unsupportedControl.test(value)) {
    throw new FullZplError('O campo ' + name + ' da etiqueta é inválido.');
  }
}

function readBlock(commands: readonly ZplCommand[], zpl: string, index: number): FullZplBlock {
  let decoder = utf8;
  let hexadecimal: string | undefined;
  let isBarcode = false;
  let isWrapped = false;
  let quantity: number | undefined;
  const codes = new Set<string>();
  const skus = new Set<string>();
  const textFields: { text: string; wrapped: boolean }[] = [];

  for (const [position, { name, value }] of commands.entries()) {
    if (name === 'CI' && /^(27|28)$/.test(value)) {
      decoder = value === '27' ? windows1252 : utf8;
    } else if (name === 'BC' && /^[NRIB]?(?:,\d{0,5}(?:,[YN]?(?:,[YN]?(?:,N?(?:,[NA]?)?)?)?)?)?$/.test(value)) {
      isBarcode = true;
    } else if (name === 'FH' && value.length <= 1) {
      hexadecimal = value || '_';
    } else if (name === 'FD' && commands[position + 1]?.name === 'FS') {
      const text = decodeField(value, hexadecimal, decoder);
      checkField(text, 'de texto', 3_072);
      const sku = /^SKU\s*:\s*(.*)$/i.exec(text);
      if (isBarcode) codes.add(barcodeValue(text));
      else if (sku) skus.add(sku[1]!.trim());
      else if (text) textFields.push({ text, wrapped: isWrapped });
    } else if (name === 'FS' && value === '') {
      hexadecimal = undefined;
      isBarcode = false;
      isWrapped = false;
    } else if (name === 'PQ' && quantity === undefined && /^\d{1,8}(?:,\d{0,8}(?:,\d{0,8}(?:,[YN]?(?:,[YN]?)?)?)?)?$/.test(value)) {
      quantity = Number(value.split(',')[0]);
    } else if (font.test(name) && /^[NRIB]?(?:,\d{0,5}(?:,\d{0,5})?)?$/.test(value)) {
      continue;
    } else if (drawingCommands[name]?.test(value)) {
      if (name === 'FB') isWrapped = true;
    } else {
      throw new FullZplError('A etiqueta ' + (index + 1) + ' contém um comando ZPL inválido ou incompatível.');
    }
  }

  const [barcode] = codes;
  const [sku] = skus;
  const descriptionFields = textFields.filter(({ text }) => text !== barcode && text !== sku && !/^(?:MLB|MLBU)\d+$/.test(text));
  const description = (descriptionFields.find(({ wrapped }) => wrapped) ?? descriptionFields[0])?.text.replace(/\\&/g, ' ').trim();
  if (codes.size !== 1 || skus.size !== 1 || !sku || !barcode || !description || quantity === undefined || quantity < 1 || quantity > maxQuantity) {
    throw new FullZplError('A etiqueta ' + (index + 1) + ' precisa conter um SKU, uma descrição, um código de barras e uma quantidade válidos.');
  }
  checkField(sku, 'SKU', 200);

  return { index, sku, barcode, description, quantity, zpl };
}

export function parseFullZpl(input: string): ParsedFullZpl {
  const zpl = input.replace(/^\uFEFF/u, '');
  if (zpl.length > 2_000_000 || unsupportedControl.test(zpl)) {
    throw new FullZplError('O arquivo ZPL excede o tamanho permitido ou contém dados inválidos.');
  }
  const commands = readCommands(zpl);
  let start: number | undefined;
  let totalQuantity = 0;
  const blocks: FullZplBlock[] = [];

  for (const [index, command] of commands.entries()) {
    if (command.name === 'XA' && start === undefined && command.value === '') {
      start = index;
    } else if (command.name === 'XZ' && start !== undefined && command.value === '') {
      const block = readBlock(commands.slice(start + 1, index), zpl.slice(commands[start]!.start, command.start + 3), blocks.length);
      blocks.push(block);
      totalQuantity += block.quantity;
      start = undefined;
    } else if (start === undefined || command.name === 'XA' || command.name === 'XZ') {
      throw new FullZplError('O arquivo contém um bloco ZPL incompleto ou dados fora da etiqueta.');
    }
  }
  if (start !== undefined || !blocks.length || totalQuantity > maxQuantity) {
    throw new FullZplError('O arquivo contém etiquetas incompletas ou excede a quantidade permitida.');
  }
  return { blocks, totalQuantity };
}

export function buildFullZplPrint(
  { blocks }: ParsedFullZpl,
  selections?: readonly { readonly index: number; readonly quantity: number }[],
): string {
  if (!selections) return blocks.map(({ zpl }) => zpl).join('\n');
  if (!selections.length) throw new FullZplError('Selecione ao menos uma etiqueta.');
  const printed = new Set<number>();
  return selections.map(({ index, quantity }) => {
    const block = blocks[index];
    if (!block || printed.has(index) || !Number.isInteger(quantity) || quantity < 1 || quantity > block.quantity) {
      throw new FullZplError('A seleção de etiquetas ou a quantidade para impressão é inválida.');
    }
    printed.add(index);
    if (quantity === block.quantity) return block.zpl;
    return block.zpl.replace(/\^PQ\d+/, '^PQ' + quantity);
  }).join('\n');
}
