import type { ModeloEtiqueta } from '@wms/shared/schemas/etiqueta';

export type ItemEtiqueta = { id: string; codigo: string; descricao: string };
export type EtiquetaRenderizada = { png: string; copies: number };
export const limitePaginasImpressao = 500;

const densidade = (dpi: ModeloEtiqueta['dpi']) => dpi === 300 ? 12 : 8;
const pontos = (mm: number, dpi: ModeloEtiqueta['dpi']) => Math.round(mm * densidade(dpi));
const comandoEmPontos = (zpl: string, nome: 'PW' | 'LL') => Number(new RegExp(`\\^${nome}(\\d+)`).exec(zpl)?.[1] ?? 0);

export function medidasEtiqueta(zpl: string, modelo: ModeloEtiqueta): ModeloEtiqueta {
  const largura = comandoEmPontos(zpl, 'PW');
  const altura = comandoEmPontos(zpl, 'LL');
  const dpmm = densidade(modelo.dpi);
  return { ...modelo, largura_mm: largura ? largura / dpmm : modelo.largura_mm, altura_mm: altura ? altura / dpmm : modelo.altura_mm };
}

export function fixarDimensoesZpl(zpl: string, modelo: ModeloEtiqueta) {
  const largura = comandoEmPontos(zpl, 'PW') ? '' : '^PW' + pontos(modelo.largura_mm, modelo.dpi);
  const altura = comandoEmPontos(zpl, 'LL') ? '' : '^LL' + pontos(modelo.altura_mm, modelo.dpi);
  return zpl.replace('^XA', '^XA' + largura + altura);
}

function campoZpl(texto: string) {
  return [...new TextEncoder().encode(texto)].map((byte) =>
    byte >= 32 && byte <= 126 && ![92, 94, 95, 126].includes(byte)
      ? String.fromCharCode(byte)
      : '_' + byte.toString(16).toUpperCase().padStart(2, '0'),
  ).join('');
}

function code128(codigo: string, largura: number, altura: number, margem: number, dpi: ModeloEtiqueta['dpi']) {
  // Code Set B uses eleven modules for every character, start and checksum. The stop uses thirteen.
  const colunas = (codigo.length + 2) * 11 + 13;
  const modulo = Math.min(10, Math.floor((largura - 2 * margem) / (colunas + 20)));
  const alturaBarras = Math.floor(altura * .37);
  if (!/^[\x20-\x7E]+$/.test(codigo) || codigo.includes('>') || modulo < Math.ceil(densidade(dpi) * .25)) {
    throw new Error('O código não cabe em Code 128 neste formato. Use uma etiqueta mais larga ou escolha QR Code.');
  }
  const x = Math.floor((largura - colunas * modulo) / 2);
  const y = altura - margem - alturaBarras;
  return { zpl: `^FO${x},${y}^BY${modulo}^BCN,${alturaBarras},N,N^FH^FD>:${campoZpl(codigo)}^FS`, limiteTexto: y - margem };
}

export function gerarEtiquetaZpl(item: ItemEtiqueta, tipo: 'produto' | 'localizacao', modelo: ModeloEtiqueta, quantidade: number) {
  if (!Number.isInteger(quantidade) || quantidade < 1 || quantidade > limitePaginasImpressao) {
    throw new Error('Informe uma quantidade de 1 a 500 etiquetas.');
  }
  const identificador = tipo === 'produto' ? 'WMS-P:' + item.id : item.codigo.trim();
  if (!identificador || /[\u0000-\u001f\u007f]/.test(identificador)) throw new Error('O código desta etiqueta é inválido.');
  const largura = pontos(modelo.largura_mm, modelo.dpi);
  const altura = pontos(modelo.altura_mm, modelo.dpi);
  const margem = pontos(2, modelo.dpi);
  const titulo = pontos(2, modelo.dpi);
  const identificacao = pontos(2.8, modelo.dpi);
  const descricao = pontos(2, modelo.dpi);
  const montarTexto = (larguraTexto: number, y: number, font: number, linhas: number, valor: string) =>
    `^FO${margem},${y}^A0N,${font},${font}^FB${larguraTexto},${linhas},0,L^FH^FD${campoZpl(valor)}^FS`;
  const descricaoLimpa = item.descricao.replace(/[\r\n\t]+/g, ' ').trim();
  const cabecalho = '^XA^CI28^LH0,0^PW' + largura + '^LL' + altura;
  const final = `^PQ${quantidade}^XZ`;
  if (modelo.simbologia === 'code128') {
    const codigo = code128(item.codigo.trim(), largura, altura, margem, modelo.dpi);
    const larguraTexto = largura - 2 * margem;
    const yDescricao = margem * 2 + identificacao;
    const linhasDescricao = Math.min(2, Math.floor((codigo.limiteTexto - yDescricao) / descricao));
    return [cabecalho, montarTexto(larguraTexto, margem, identificacao, 1, item.codigo.trim()),
      linhasDescricao > 0 ? montarTexto(larguraTexto, yDescricao, descricao, linhasDescricao, descricaoLimpa) : '', codigo.zpl, final].join('\n');
  }
  const bytes = new TextEncoder().encode(identificador).length;
  // Upper bounds for byte mode, medium QR correction, plus the four-module quiet zone on each side.
  const modulos = bytes <= 42 ? 37 : bytes <= 84 ? 45 : bytes <= 152 ? 57 : bytes <= 213 ? 65 : bytes <= 407 ? 85 : 113;
  const ampliacao = Math.min(10, Math.floor((altura - 2 * margem) / modulos), Math.floor(largura * .43 / modulos));
  if (bytes > 666 || ampliacao < Math.ceil(densidade(modelo.dpi) * .25)) {
    throw new Error('O código precisa de uma etiqueta maior para manter a leitura.');
  }
  const quiet = ampliacao * 4;
  const xCodigo = largura - margem - (modulos - 4) * ampliacao;
  const yCodigo = Math.max(margem + quiet, Math.floor((altura - (modulos - 8) * ampliacao) / 2));
  const larguraTexto = xCodigo - margem - quiet;
  return [
    cabecalho,
    montarTexto(larguraTexto, margem, titulo, 1, tipo === 'produto' ? 'PRODUTO' : 'LOCALIZAÇÃO'),
    montarTexto(larguraTexto, margem + titulo + margem, identificacao, 2, item.codigo.trim()),
    montarTexto(larguraTexto, margem + titulo + margem + 2 * identificacao + margem, descricao, 2, descricaoLimpa),
    `^FO${xCodigo},${yCodigo}^BQN,2,${ampliacao}^FH^FDMA,${campoZpl(identificador)}^FS`,
    final,
  ].join('\n');
}

export async function renderizarEtiquetas(zpl: string, modelo: ModeloEtiqueta): Promise<EtiquetaRenderizada[]> {
  const [{ parse }, { layout, renderPrinted }] = await Promise.all([import('@zplkit/core'), import('@zplkit/render')]);
  const dpmm = densidade(modelo.dpi);
  const parsed = parse(zpl);
  const layouts = layout(parsed.commands, { dpmm });
  if (parsed.diagnostics.length || !layouts.length || layouts.some((etiqueta) =>
    etiqueta.unsupported.length || etiqueta.elements.some((elemento) => elemento.kind === 'placeholder'))) {
    throw new Error('Há um comando ZPL que não pode ser pré-visualizado neste navegador.');
  }
  const widthMm = modelo.largura_mm;
  const heightMm = modelo.altura_mm;
  if (widthMm <= 0 || heightMm <= 0 || widthMm > 150 || heightMm > 150 ||
    widthMm * heightMm * dpmm * dpmm * layouts.length > 22_000_000) {
    throw new Error('Abra um lote menor ou confira as dimensões do modelo.');
  }
  return renderPrinted(zpl, { widthMm, heightMm, dpmm, grayscale: false });
}

export function baixarZpl(zpl: string, nome: string) {
  const link = document.createElement('a');
  const url = URL.createObjectURL(new Blob([zpl], { type: 'application/octet-stream' }));
  link.href = url;
  link.download = nome;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export async function imprimirNoNavegador(etiquetas: EtiquetaRenderizada[], modelo: ModeloEtiqueta) {
  const quantidade = etiquetas.reduce((total, etiqueta) => total + etiqueta.copies, 0);
  if (quantidade < 1 || quantidade > limitePaginasImpressao) throw new Error('Selecione até 500 etiquetas por impressão.');
  document.getElementById('wms-impressao-etiquetas')?.remove();
  const frame = document.createElement('iframe');
  frame.id = 'wms-impressao-etiquetas';
  frame.title = 'Impressão de etiquetas';
  Object.assign(frame.style, { width: '0', height: '0', position: 'fixed', border: '0' });
  document.body.append(frame);
  try {
    const visual = frame.contentWindow;
    const doc = frame.contentDocument;
    if (!visual || !doc) throw new Error('O navegador não abriu a impressão. Tente novamente.');
    doc.title = 'Etiquetas WMS';
    const largura = modelo.largura_mm.toFixed(3) + 'mm';
    const altura = modelo.altura_mm.toFixed(3) + 'mm';
    const style = doc.createElement('style');
    style.textContent = `@page{size:${largura} ${altura};margin:0} html,body{margin:0;padding:0} img{display:block;width:${largura};height:${altura};object-fit:fill;break-inside:avoid;image-rendering:pixelated} img:not(:last-child){break-after:page}`;
    doc.head.append(style);
    const imagens = etiquetas.flatMap(({ png, copies }) => Array.from({ length: copies }, () => {
      const imagem = doc.createElement('img');
      imagem.src = 'data:image/png;base64,' + png;
      doc.body.append(imagem);
      return imagem.decode();
    }));
    await Promise.all(imagens);
    visual.addEventListener('afterprint', () => frame.remove(), { once: true });
    visual.print();
  } catch (error) {
    frame.remove();
    throw error;
  }
}
