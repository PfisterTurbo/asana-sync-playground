import { describe, expect, it } from 'vitest';
import { parseConfig, renderConfig } from '../src/config';

const base = `
projectId: 1210000000000000123
sections:
  backlog: "1210000000000000201"
  readyForDev: 1210000000000000202
  inProgress: "1210000000000000203"
  inReview: "1210000000000000204"
  changesRequested: "1210000000000000205"
  done: "1210000000000000206"
`;

describe('config file', () => {
  it('keeps every digit of long IDs, even unquoted ones', () => {
    const c = parseConfig(base);
    expect(c.projectId).toBe('1210000000000000123');
    expect(c.sections.readyForDev).toBe('1210000000000000202');
  });

  it('fills in sensible defaults', () => {
    const c = parseConfig(base);
    expect(c).toMatchObject({ ciWorkflow: 'CI', customFields: 'auto', dryRun: false, labels: { createTask: 'asana', fromAsana: 'from-asana' } });
    expect(c.ignoreActors).toEqual(['github-actions[bot]']);
  });

  it('reads dryRun, customFields and labels', () => {
    const c = parseConfig(base + 'dryRun: true\ncustomFields: off\nciWorkflow: Tests\nlabels:\n  createTask: track\n');
    expect(c).toMatchObject({ dryRun: true, customFields: 'off', ciWorkflow: 'Tests', labels: { createTask: 'track' } });
  });

  it('explains what is wrong', () => {
    expect(() => parseConfig('sections: {}')).toThrow(/projectId/);
    expect(() => parseConfig(base.replace(/  done:.*\n/, ''))).toThrow(/sections.done/);
    expect(() => parseConfig(base + 'customFields: maybe')).toThrow(/auto/);
    expect(() => parseConfig(base.replace('1210000000000000123', 'abc'))).toThrow(/projectId/);
  });

  it('round-trips what setup prints', () => {
    const c = parseConfig(base + 'dryRun: true');
    expect(parseConfig(renderConfig(c))).toEqual(c);
  });
});
