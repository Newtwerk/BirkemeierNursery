// Tiny Excel (.xlsx) writer: one sheet, cell fills, bold text and number format.
// No library needed. An .xlsx file is a zip of a few XML files; this builds the
// zip without compression, which every spreadsheet app accepts.
// Opens in Excel, Numbers and Google Sheets.

const enc = new TextEncoder();

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// files: [{ name, text }] -> Uint8Array of a stored (uncompressed) zip.
function zip(files) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const data = enc.encode(f.text);
    const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true); // UTF-8 names
    local.setUint16(8, 0, true); // stored
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, name.length, true);
    parts.push(new Uint8Array(local.buffer), name, data);

    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true);
    cen.setUint16(4, 20, true);
    cen.setUint16(6, 20, true);
    cen.setUint16(8, 0x0800, true);
    cen.setUint32(16, crc, true);
    cen.setUint32(20, data.length, true);
    cen.setUint32(24, data.length, true);
    cen.setUint16(28, name.length, true);
    cen.setUint32(42, offset, true);
    central.push(new Uint8Array(cen.buffer), name);
    offset += 30 + name.length + data.length;
  }
  const centralSize = central.reduce((s, p) => s + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((s, p) => s + p.length, 0));
  let pos = 0;
  for (const p of all) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const colName = (i) => (i < 26 ? String.fromCharCode(65 + i) : String.fromCharCode(64 + Math.floor(i / 26)) + String.fromCharCode(65 + (i % 26)));
const argb = (hex) => 'FF' + hex.replace('#', '').toUpperCase();

// rows: array of arrays of cells. A cell is a value (number or text) or
// { v, fill: '#rrggbb', color: '#rrggbb', bold: true }.
// widths: column widths in characters.
// Numbers are centered in their cells; text can be centered with { center: true }.
export function buildXlsx({ sheetName = 'Sheet1', rows, widths = [], fontSize = 11, rowHeight = null }) {
  // Collect the distinct styles used and give each an index.
  const styleKeys = ['||0|0|0']; // default
  const fills = ['none', 'gray125'];
  const fonts = [{ color: null, bold: false }];
  const styleIndex = (cell, isNum) => {
    const fill = cell?.fill || '';
    const color = cell?.color || '';
    const bold = cell?.bold ? 1 : 0;
    const center = isNum || cell?.center ? 1 : 0;
    const key = `${fill}|${color}|${bold}|${isNum ? 1 : 0}|${center}`;
    let i = styleKeys.indexOf(key);
    if (i < 0) {
      styleKeys.push(key);
      i = styleKeys.length - 1;
    }
    return i;
  };

  const sheetRows = rows
    .map((row, r) => {
      const cells = row
        .map((cell, c) => {
          const v = cell && typeof cell === 'object' ? cell.v : cell;
          if (v === null || v === undefined || v === '') {
            return cell && typeof cell === 'object' && cell.fill ? `<c r="${colName(c)}${r + 1}" s="${styleIndex(cell, false)}"/>` : '';
          }
          const isNum = typeof v === 'number' && Number.isFinite(v);
          const s = styleIndex(cell && typeof cell === 'object' ? cell : null, isNum);
          const ref = `${colName(c)}${r + 1}`;
          return isNum
            ? `<c r="${ref}" s="${s}"><v>${v}</v></c>`
            : `<c r="${ref}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${xml(v)}</t></is></c>`;
        })
        .join('');
      return `<row r="${r + 1}"${rowHeight ? ` ht="${rowHeight}" customHeight="1"` : ''}>${cells}</row>`;
    })
    .join('');

  // Build fills, fonts and cell formats from the collected keys.
  const fillIdx = new Map();
  const fontIdx = new Map([['|0', 0]]);
  const xfs = styleKeys.map((key) => {
    const [fill, color, bold, isNum, center] = key.split('|');
    let fi = 0;
    if (fill) {
      if (!fillIdx.has(fill)) {
        fills.push(fill);
        fillIdx.set(fill, fills.length - 1);
      }
      fi = fillIdx.get(fill);
    }
    const fontKey = `${color}|${bold}`;
    if (!fontIdx.has(fontKey)) {
      fonts.push({ color: color || null, bold: bold === '1' });
      fontIdx.set(fontKey, fonts.length - 1);
    }
    const numFmt = isNum === '1' ? 3 : 0; // 3 = #,##0
    const align = `<alignment vertical="center"${center === '1' ? ' horizontal="center"' : ''}/>`;
    return `<xf numFmtId="${numFmt}" fontId="${fontIdx.get(fontKey)}" fillId="${fi}" borderId="0" xfId="0"${numFmt ? ' applyNumberFormat="1"' : ''}${fi ? ' applyFill="1"' : ''} applyFont="1" applyAlignment="1">${align}</xf>`;
  });

  const fontXml = fonts
    .map((f) => `<font>${f.bold ? '<b/>' : ''}<sz val="${fontSize}"/>${f.color ? `<color rgb="${argb(f.color)}"/>` : ''}<name val="Calibri"/></font>`)
    .join('');
  const fillXml = fills
    .map((f) =>
      f === 'none' || f === 'gray125'
        ? `<fill><patternFill patternType="${f}"/></fill>`
        : `<fill><patternFill patternType="solid"><fgColor rgb="${argb(f)}"/><bgColor indexed="64"/></patternFill></fill>`,
    )
    .join('');

  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="${fonts.length}">${fontXml}</fonts>
<fills count="${fills.length}">${fillXml}</fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

  const cols = widths.length
    ? `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>`
    : '';
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
${cols}<sheetData>${sheetRows}</sheetData></worksheet>`;

  const files = [
    {
      name: '[Content_Types].xml',
      text: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`,
    },
    {
      name: '_rels/.rels',
      text: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`,
    },
    {
      name: 'xl/workbook.xml',
      text: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets><sheet name="${xml(sheetName.slice(0, 31))}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      text: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`,
    },
    { name: 'xl/worksheets/sheet1.xml', text: sheet },
    { name: 'xl/styles.xml', text: styles },
  ];
  return zip(files);
}
