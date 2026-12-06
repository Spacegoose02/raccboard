import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

let forms;
beforeAll(async () => {
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-forms-'));
  forms = await import('../../server/forms.js');
});

const def = () => forms.cleanFields([
  { label: 'Subject', type: 'text', required: true },
  { label: 'Details', type: 'textarea' },
  { label: 'Needed by', type: 'date', maps_to: 'due_date' },
  { label: 'Area', type: 'select', options: ['Kitchen', 'Garden'] },
  { label: 'Urgent', type: 'checkbox' },
]);

describe('form fields', () => {
  it('gives keys, picks the first text question as the card title and keeps choices', () => {
    const f = def();
    expect(f.map((q) => q.key)).toEqual(['q1', 'q2', 'q3', 'q4', 'q5']);
    expect(f[0].maps_to).toBe('title');
    expect(f[3].options).toEqual(['Kitchen', 'Garden']);
  });
  it('refuses empty forms, unlabeled questions and dropdowns without choices', () => {
    expect(() => forms.cleanFields([])).toThrow(/at least one/);
    expect(() => forms.cleanFields([{ label: '' }])).toThrow(/needs a label/);
    expect(() => forms.cleanFields([{ label: 'Pick', type: 'select', options: [] }])).toThrow(/choice/);
    expect(() => forms.cleanFields([{ label: 'When', type: 'text', maps_to: 'due_date' }])).toThrow(/date question/);
  });
});

describe('answers to a card', () => {
  const form = () => ({ title: 'Requests', fields: def() });
  it('uses the title question, sets the due date and lists the rest', () => {
    const c = forms.buildCard(form(), { q1: 'Fix the tap', q2: 'It drips', q3: '2026-12-24', q4: 'Kitchen', q5: true });
    expect(c.title).toBe('Fix the tap');
    expect(c.due_date).toBe('2026-12-24');
    expect(c.description).toContain('**Details**  \nIt drips');
    expect(c.description).toContain('**Urgent**  \nYes');
    expect(c.description).not.toContain('Subject');
  });
  it('checks required answers, dates and choices', () => {
    expect(() => forms.buildCard(form(), {})).toThrow(/Please answer "Subject"/);
    expect(() => forms.buildCard(form(), { q1: 'x', q3: 'tomorrow' })).toThrow(/needs a date/);
    expect(() => forms.buildCard(form(), { q1: 'x', q4: 'Attic' })).toThrow(/options/);
  });
  it('escapes Markdown so answers cannot add links or images', () => {
    const c = forms.buildCard(form(), { q1: 'x', q2: '![x](http://evil/img) [click](http://evil)' });
    expect(c.description).not.toMatch(/!\[x\]\(http/);
    expect(c.description).toContain('\\[click\\]\\(http://evil\\)');
  });
});
