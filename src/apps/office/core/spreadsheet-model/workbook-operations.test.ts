import { describe, expect, it } from 'vitest';
import { createWorkbookDocument } from './workbook-model';
import { addWorkbookSheet, deleteWorkbookColumn, deleteWorkbookRow, duplicateWorkbookSheet, insertWorkbookColumn, insertWorkbookRow, renameWorkbookSheet, sortWorkbookSheet } from './workbook-operations';
import { WorkbookFormulaEngine } from './formula-engine';

describe('workbook structure and reference remapping', () => {
  it('adjusts local and cross-sheet references on row insertion and deletion without rewriting strings', () => {
    const workbook = createWorkbookDocument();
    const sheet = workbook.sheets[0];
    sheet.cells = { A2: { value: '10' }, A3: { value: '20' }, B2: { value: '=A2*2' }, B3: { value: '=SUM(A2:A3)' }, C2: { value: '="A2"&A2' } };
    const other = addWorkbookSheet(workbook);
    other.sheets[1].cells.D1 = { value: "='Sheet 1'!A2" };
    const inserted = insertWorkbookRow(other, sheet.id, 2);
    expect(inserted.sheets[0].cells.A3.value).toBe('10');
    expect(inserted.sheets[0].cells.B3.value).toBe('=A3*2');
    expect(inserted.sheets[0].cells.B4.value).toBe('=SUM(A3:A4)');
    expect(inserted.sheets[0].cells.C3.value).toBe('="A2"&A3');
    expect(inserted.sheets[1].cells.D1.value).toBe("='Sheet 1'!A3");
    const restored = deleteWorkbookRow(inserted, sheet.id, 2);
    expect(restored.sheets[0].cells.B2.value).toBe('=A2*2');
    expect(restored.sheets[0].cells.B3.value).toBe('=SUM(A2:A3)');
    const deleted = deleteWorkbookRow(restored, sheet.id, 2);
    expect(deleted.sheets[0].cells.B3?.value).toBeUndefined();
    expect(deleted.sheets[0].cells.B2.value).toBe('=SUM(#REF!)');
    expect(new WorkbookFormulaEngine(deleted).getCell(sheet.id, 'B2')).toEqual({ type: 'error', code: '#REF!' });
  });

  it('sorts evaluated rows stably and remaps formulas to their new rows', () => {
    const workbook = createWorkbookDocument();
    const sheet = workbook.sheets[0];
    sheet.cells = {
      A1: { value: 'Name' }, B1: { value: 'Score' }, C1: { value: 'Double' },
      A2: { value: 'Twenty' }, B2: { value: '20' }, C2: { value: '=B2*2' },
      A3: { value: 'Ten' }, B3: { value: '10' }, C3: { value: '=B3*2' },
      A4: { value: 'Thirty' }, B4: { value: '30' }, C4: { value: '=B4*2' },
    };
    const sorted = sortWorkbookSheet(workbook, sheet.id, 2, true);
    expect(sorted.sheets[0].cells.A2.value).toBe('Ten');
    expect(sorted.sheets[0].cells.A3.value).toBe('Twenty');
    expect(sorted.sheets[0].cells.A4.value).toBe('Thirty');
    expect(sorted.sheets[0].cells.C2.value).toBe('=B2*2');
    expect(new WorkbookFormulaEngine(sorted).getCell(sheet.id, 'C2')).toBe(20);
  });

  it('renames cross-sheet formula references without rewriting string literals', () => {
    const workbook = createWorkbookDocument();
    const source = workbook.sheets[0];
    source.cells.A1 = { value: '12' };
    const added = addWorkbookSheet(workbook);
    added.sheets[1].cells.B1 = { value: "='Sheet 1'!A1*2&\" Sheet 1!A1 \"" };
    const renamed = renameWorkbookSheet(added, source.id, 'Sales Data');
    expect(renamed.sheets[1].cells.B1.value).toBe("='Sales Data'!A1*2&\" Sheet 1!A1 \"");
    expect(new WorkbookFormulaEngine(renamed).getCell(renamed.sheets[1].id, 'B1')).toBe('24 Sheet 1!A1 ');
  });

  it('adds, renames, duplicates, and validates multiple sheets', () => {
    const workbook = createWorkbookDocument();
    const added = addWorkbookSheet(workbook);
    expect(added.sheets).toHaveLength(2);
    expect(added.activeSheetId).toBe(added.sheets[1].id);
    const renamed = renameWorkbookSheet(added, added.activeSheetId, 'Analysis');
    expect(renamed.sheets[1].name).toBe('Analysis');
    expect(() => renameWorkbookSheet(renamed, renamed.activeSheetId, 'Sheet 1')).toThrow('unique');
    const duplicated = duplicateWorkbookSheet(renamed, renamed.activeSheetId);
    expect(duplicated.sheets).toHaveLength(3);
    expect(duplicated.sheets[2].id).not.toBe(duplicated.sheets[1].id);
    expect(duplicated.sheets[2].name).toBe('Analysis copy');
  });

  it('adjusts references on column insertion and deletion without throwing', () => {
    const workbook = createWorkbookDocument();
    const sheet = workbook.sheets[0];
    sheet.cells = { A1: { value: '2' }, B1: { value: '=A1*3' }, C1: { value: '=SUM(A1:B1)' } };
    const inserted = insertWorkbookColumn(workbook, sheet.id, 1);
    expect(inserted.sheets[0].cells.B1.value).toBe('2');
    expect(inserted.sheets[0].cells.C1.value).toBe('=B1*3');
    expect(inserted.sheets[0].cells.D1.value).toBe('=SUM(B1:C1)');
    expect(new WorkbookFormulaEngine(inserted).getCell(sheet.id, 'D1')).toBe(8);
    const restored = deleteWorkbookColumn(inserted, sheet.id, 1);
    expect(restored.sheets[0].cells.B1.value).toBe('=A1*3');
    expect(restored.sheets[0].cells.C1.value).toBe('=SUM(A1:B1)');
    expect(new WorkbookFormulaEngine(restored).getCell(sheet.id, 'C1')).toBe(8);
  });

  it('remaps lowercase references on row and column operations and sheet rename', () => {
    const workbook = createWorkbookDocument();
    const sheet = workbook.sheets[0];
    sheet.cells = { A2: { value: '10' }, B2: { value: '=a2*2' }, B3: { value: '=sum(a2:a3)' } };
    const inserted = insertWorkbookRow(workbook, sheet.id, 2);
    expect(inserted.sheets[0].cells.B3.value).toBe('=a3*2');
    expect(inserted.sheets[0].cells.B4.value).toBe('=sum(a3:a4)');
    expect(new WorkbookFormulaEngine(inserted).getCell(sheet.id, 'B4')).toBe(10);

    const columned = insertWorkbookColumn(workbook, sheet.id, 2);
    // Column A is before the insertion point, so the reference keeps pointing at A2
    // (the remap canonicalizes the letter case while doing so).
    expect(columned.sheets[0].cells.C2.value).toBe('=A2*2');
    expect(new WorkbookFormulaEngine(columned).getCell(sheet.id, 'C2')).toBe(20);

    const other = addWorkbookSheet(workbook);
    other.sheets[1].cells.D1 = { value: "='Sheet 1'!a2&\"x\"" };
    const renamed = renameWorkbookSheet(other, sheet.id, 'Sales Data');
    expect(renamed.sheets[1].cells.D1.value).toBe("='Sales Data'!a2&\"x\"");
    expect(new WorkbookFormulaEngine(renamed).getCell(renamed.sheets[1].id, 'D1')).toBe('10x');
  });
});
