import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildXlsxBuffer,
  buildZipBuffer,
} from '../../../../test/helpers/xlsx-fixture.js';
import {
  RosterFileTooLargeError,
  InvalidRosterError,
  InvalidRosterFileTypeError,
} from '../application/types/academic-setup.types.js';
import { RosterFileParser } from './roster-file.parser.js';

describe('RosterFileParser with strict CSV and bounded XLSX parsing', () => {
  const parser = new RosterFileParser();

  it('parses UTF-8 CSV with a BOM, quoted commas, escaped quotes, and newlines while preserving physical row numbers', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'magnalia-csv-'));
    const filePath = join(dir, 'nomina.csv');
    try {
      const csv =
        '\uFEFFNombre , Correo \r\n' +
        '"Pérez,\n""Ana""",ana.perez@ucb.edu.bo\r\n' +
        '   ,   \r\n' +
        'Luis Gómez,luis.gomez@ucb.edu.bo\r\n';
      writeFileSync(filePath, Buffer.from(csv, 'utf8'));

      const rows = await parser.parse({
        filePath,
        mimeType: 'text/csv',
      });

      expect(rows).toEqual([
        { rowNumber: 2, name: 'Pérez,\n"Ana"', email: 'ana.perez@ucb.edu.bo' },
        { rowNumber: 5, name: 'Luis Gómez', email: 'luis.gomez@ucb.edu.bo' },
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects an unclosed CSV quote even after a valid row', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'magnalia-csv-quote-'));
    const filePath = join(dir, 'malformado.csv');
    try {
      const csv =
        'nombre,correo\n' +
        'Ana Pérez,ana.perez@ucb.edu.bo\n' +
        'Luis Gómez,"luis.gomez@ucb.edu.bo\n';
      writeFileSync(filePath, Buffer.from(csv, 'utf8'));

      await expect(
        parser.parse({
          filePath,
          mimeType: 'text/csv',
        }),
      ).rejects.toBeInstanceOf(InvalidRosterFileTypeError);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('preserves XLSX row numbers with a self-closing row, a missing row, styled empty cells, and rich text', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'magnalia-xlsx-coords-'));
    const filePath = join(dir, 'libro-real.xlsx');
    try {
      const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
        <workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
          <sheets><sheet name="Hoja1" sheetId="1" r:id="rId1"/></sheets>
        </workbook>`;
      const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
        <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
          <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
        </Relationships>`;
      const sharedStringsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
        <sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="5" uniqueCount="5">
          <si><t>Nombre</t></si>
          <si><t>Correo</t></si>
          <si><r><t>Ana </t></r><r><t>Pérez</t></r></si>
          <si><t>ana.perez@ucb.edu.bo</t></si>
          <si><t>luis.gomez@ucb.edu.bo</t></si>
        </sst>`;
      const sheet1Xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
        <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
          <sheetData>
            <row r="1"><c r="A1" t="s" s="1"><v>0</v></c><c r="B1" t="s" s="1"><v>1</v></c></row>
            <row r="2"/>
            <row r="3"><c r="A3" t="s"><v>2</v></c><c r="B3" t="s"><v>3</v></c></row>
            <row r="4"><c r="A4" s="2"/><c r="B4" s="2"></c></row>
            <row r="6"><c r="A6" t="inlineStr"><is><t>Luis Gómez</t></is></c><c r="B6" t="s"><v>4</v></c></row>
          </sheetData>
        </worksheet>`;

      const xlsx = buildZipBuffer([
        { name: 'xl/workbook.xml', content: workbookXml },
        { name: 'xl/_rels/workbook.xml.rels', content: relsXml },
        { name: 'xl/sharedStrings.xml', content: sharedStringsXml },
        { name: 'xl/worksheets/sheet1.xml', content: sheet1Xml },
      ]);
      writeFileSync(filePath, xlsx);

      const rows = await parser.parse({
        filePath,
        mimeType:
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });

      expect(rows).toEqual([
        { rowNumber: 3, name: 'Ana Pérez', email: 'ana.perez@ucb.edu.bo' },
        { rowNumber: 6, name: 'Luis Gómez', email: 'luis.gomez@ucb.edu.bo' },
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects out-of-range XLSX coordinates, multiple worksheets, missing workbooks, disguised PDFs, and ZIP bombs over 10 MiB', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'magnalia-xlsx-sec-'));
    try {
      const badCoordXlsx = buildZipBuffer([
        {
          name: 'xl/workbook.xml',
          content:
            '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="H1" sheetId="1" r:id="rId1"/></sheets></workbook>',
        },
        {
          name: 'xl/_rels/workbook.xml.rels',
          content:
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
        },
        {
          name: 'xl/worksheets/sheet1.xml',
          content:
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="ZZZ1" t="inlineStr"><is><t>fuera</t></is></c></row></sheetData></worksheet>',
        },
      ]);
      const badCoordPath = join(dir, 'bad-coord.xlsx');
      writeFileSync(badCoordPath, badCoordXlsx);
      await expect(
        parser.parse({
          filePath: badCoordPath,
          mimeType:
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        }),
      ).rejects.toBeInstanceOf(InvalidRosterFileTypeError);

      const multiSheet = buildXlsxBuffer([
        { name: 'Hoja1', rows: [['nombre', 'correo'], ['Ana', 'ana@ucb.edu.bo']] },
        { name: 'Hoja2', rows: [['extra']] },
      ]);
      const multiPath = join(dir, 'multi.xlsx');
      writeFileSync(multiPath, multiSheet);
      await expect(
        parser.parse({
          filePath: multiPath,
          mimeType:
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        }),
      ).rejects.toBeInstanceOf(InvalidRosterError);

      const plainZip = buildZipBuffer([
        { name: 'hola.txt', content: 'no es xlsx' },
      ]);
      const zipPath = join(dir, 'plain.xlsx');
      writeFileSync(zipPath, plainZip);
      await expect(
        parser.parse({
          filePath: zipPath,
          mimeType:
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        }),
      ).rejects.toBeInstanceOf(InvalidRosterFileTypeError);

      const pdfBytes = Buffer.from('%PDF-1.7\nfalso csv\n', 'ascii');
      const pdfPath = join(dir, 'fake.csv');
      writeFileSync(pdfPath, pdfBytes);
      await expect(
        parser.parse({
          filePath: pdfPath,
          mimeType: 'text/csv',
        }),
      ).rejects.toBeInstanceOf(InvalidRosterFileTypeError);

      const bombXml = `<xml>${'A'.repeat(11 * 1024 * 1024)}</xml>`;
      const zipBomb = buildZipBuffer([
        { name: 'xl/workbook.xml', content: bombXml, compress: true },
      ]);
      expect(zipBomb.length).toBeLessThan(200 * 1024);
      const bombPath = join(dir, 'bomb.xlsx');
      writeFileSync(bombPath, zipBomb);
      await expect(
        parser.parse({
          filePath: bombPath,
          mimeType:
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        }),
      ).rejects.toBeInstanceOf(RosterFileTooLargeError);

      // Reject a workbook whose second worksheet points to a missing XML entry.
      const missingSheetXlsx = buildZipBuffer([
        {
          name: 'xl/workbook.xml',
          content:
            '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Hoja1" sheetId="1" r:id="rId1"/><sheet name="HojaRota" sheetId="2" r:id="rId2"/></sheets></workbook>',
        },
        {
          name: 'xl/_rels/workbook.xml.rels',
          content:
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>',
        },
        {
          name: 'xl/worksheets/sheet1.xml',
          content:
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>nombre</t></is></c><c r="B1" t="inlineStr"><is><t>correo</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>Ana</t></is></c><c r="B2" t="inlineStr"><is><t>ana@ucb.edu.bo</t></is></c></row></sheetData></worksheet>',
        },
      ]);
      const missingSheetPath = join(dir, 'missing-sheet.xlsx');
      writeFileSync(missingSheetPath, missingSheetXlsx);
      await expect(
        parser.parse({
          filePath: missingSheetPath,
          mimeType:
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        }),
      ).rejects.toBeInstanceOf(InvalidRosterFileTypeError);

      // Reject a second worksheet without sheetData and return 415 for the workbook.
      const brokenSheetXlsx = buildZipBuffer([
        {
          name: 'xl/workbook.xml',
          content:
            '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Hoja1" sheetId="1" r:id="rId1"/><sheet name="HojaSinSheetData" sheetId="2" r:id="rId2"/></sheets></workbook>',
        },
        {
          name: 'xl/_rels/workbook.xml.rels',
          content:
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>',
        },
        {
          name: 'xl/worksheets/sheet1.xml',
          content:
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>nombre</t></is></c><c r="B1" t="inlineStr"><is><t>correo</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>Ana</t></is></c><c r="B2" t="inlineStr"><is><t>ana@ucb.edu.bo</t></is></c></row></sheetData></worksheet>',
        },
        {
          name: 'xl/worksheets/sheet2.xml',
          content:
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>',
        },
      ]);
      const brokenSheetPath = join(dir, 'broken-sheet.xlsx');
      writeFileSync(brokenSheetPath, brokenSheetXlsx);
      await expect(
        parser.parse({
          filePath: brokenSheetPath,
          mimeType:
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        }),
      ).rejects.toBeInstanceOf(InvalidRosterFileTypeError);

      // A worksheet with an empty sheetData element is valid and counts as empty.
      const validEmptySecondSheetXlsx = buildZipBuffer([
        {
          name: 'xl/workbook.xml',
          content:
            '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Hoja1" sheetId="1" r:id="rId1"/><sheet name="HojaVacia" sheetId="2" r:id="rId2"/></sheets></workbook>',
        },
        {
          name: 'xl/_rels/workbook.xml.rels',
          content:
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>',
        },
        {
          name: 'xl/worksheets/sheet1.xml',
          content:
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>nombre</t></is></c><c r="B1" t="inlineStr"><is><t>correo</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>Ana</t></is></c><c r="B2" t="inlineStr"><is><t>ana@ucb.edu.bo</t></is></c></row></sheetData></worksheet>',
        },
        {
          name: 'xl/worksheets/sheet2.xml',
          content:
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData/></worksheet>',
        },
      ]);
      const validEmptyPath = join(dir, 'valid-empty-second.xlsx');
      writeFileSync(validEmptyPath, validEmptySecondSheetXlsx);
      const parsedValid = await parser.parse({
        filePath: validEmptyPath,
        mimeType:
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      expect(parsedValid).toEqual([
        { rowNumber: 2, name: 'Ana', email: 'ana@ucb.edu.bo' },
      ]);

      const parsedWpsMime = await parser.parse({
        filePath: validEmptyPath,
        mimeType: 'application/wps-office.xlsx',
      });
      expect(parsedWpsMime).toEqual([
        { rowNumber: 2, name: 'Ana', email: 'ana@ucb.edu.bo' },
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
