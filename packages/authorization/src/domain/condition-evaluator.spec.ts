import { evaluateCondition } from './condition-evaluator';
import { type ConditionExpression } from './authorization.types';

describe('evaluateCondition', () => {
  it('evaluates strictly typed comparisons without coercion', () => {
    expect(
      evaluateCondition(
        { op: 'eq', path: ['resource', 'amount'], value: 42 },
        { resource: { amount: 42 } },
      ),
    ).toBe('MATCH');
    expect(
      evaluateCondition(
        { op: 'eq', path: ['resource', 'amount'], value: '42' },
        { resource: { amount: 42 } },
      ),
    ).toBe('NO_MATCH');
  });

  it('supports bounded boolean expressions', () => {
    const condition: ConditionExpression = {
      op: 'and',
      terms: [
        { op: 'exists', path: ['subject', 'id'], value: true },
        {
          op: 'or',
          terms: [
            { op: 'eq', path: ['context', 'environment'], value: 'test' },
            { op: 'eq', path: ['context', 'environment'], value: 'production' },
          ],
        },
      ],
    };
    expect(
      evaluateCondition(condition, {
        subject: { id: 'account-1' },
        context: { environment: 'production' },
      }),
    ).toBe('MATCH');
  });

  it('does not traverse prototype properties', () => {
    expect(
      evaluateCondition(
        { op: 'exists', path: ['subject', 'constructor'], value: true },
        { subject: {} },
      ),
    ).toBe('NO_MATCH');
  });

  it('treats a present null value as existing', () => {
    expect(
      evaluateCondition(
        { op: 'exists', path: ['resource', 'ownerId'], value: true },
        { resource: { ownerId: null } },
      ),
    ).toBe('MATCH');
    expect(
      evaluateCondition(
        { op: 'exists', path: ['resource', 'ownerId'], value: false },
        { resource: { ownerId: null } },
      ),
    ).toBe('NO_MATCH');
  });

  it('returns indeterminate for incompatible ordered comparisons', () => {
    expect(
      evaluateCondition(
        { op: 'gt', path: ['resource', 'amount'], value: 10 },
        { resource: { amount: '11' } },
      ),
    ).toBe('INDETERMINATE');
  });

  it('bounds recursive evaluation', () => {
    let expression: ConditionExpression = {
      op: 'eq',
      path: ['context', 'flag'],
      value: true,
    };
    for (let index = 0; index < 10; index += 1) {
      expression = { op: 'not', term: expression };
    }

    expect(evaluateCondition(expression, { context: { flag: true } })).toBe(
      'INDETERMINATE',
    );
  });
});
