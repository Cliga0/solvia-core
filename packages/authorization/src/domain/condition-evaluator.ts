import {
  type AuthorizationValue,
  type ConditionExpression,
} from './authorization.types';

export type ConditionResult = 'MATCH' | 'NO_MATCH' | 'INDETERMINATE';

const FORBIDDEN_PATH_PARTS = new Set(['__proto__', 'prototype', 'constructor']);
const MAX_CONDITION_NODES = 64;
const MAX_CONDITION_DEPTH = 8;

export function evaluateCondition(
  expression: ConditionExpression,
  attributes: Readonly<Record<string, AuthorizationValue>>,
): ConditionResult {
  let nodesVisited = 0;

  const visit = (
    condition: ConditionExpression,
    depth: number,
  ): ConditionResult => {
    nodesVisited += 1;
    if (nodesVisited > MAX_CONDITION_NODES || depth > MAX_CONDITION_DEPTH) {
      return 'INDETERMINATE';
    }

    switch (condition.op) {
      case 'and': {
        let indeterminate = false;
        for (const term of condition.terms) {
          const result = visit(term, depth + 1);
          if (result === 'NO_MATCH') {
            return 'NO_MATCH';
          }
          if (result === 'INDETERMINATE') {
            indeterminate = true;
          }
        }
        return indeterminate ? 'INDETERMINATE' : 'MATCH';
      }
      case 'or': {
        let indeterminate = false;
        for (const term of condition.terms) {
          const result = visit(term, depth + 1);
          if (result === 'MATCH') {
            return 'MATCH';
          }
          if (result === 'INDETERMINATE') {
            indeterminate = true;
          }
        }
        return indeterminate ? 'INDETERMINATE' : 'NO_MATCH';
      }
      case 'not': {
        const result = visit(condition.term, depth + 1);
        return result === 'MATCH'
          ? 'NO_MATCH'
          : result === 'NO_MATCH'
            ? 'MATCH'
            : 'INDETERMINATE';
      }
      default: {
        const attribute = resolveOwnPropertyPath(attributes, condition.path);
        if (!attribute.found) {
          return condition.op === 'exists' && condition.value === false
            ? 'MATCH'
            : condition.op === 'exists'
              ? 'NO_MATCH'
              : 'INDETERMINATE';
        }

        if (condition.op === 'exists') {
          return true === condition.value ? 'MATCH' : 'NO_MATCH';
        }

        const compared = compareCondition(
          condition.op,
          attribute.value,
          condition.value,
        );
        return compared === null
          ? 'INDETERMINATE'
          : compared
            ? 'MATCH'
            : 'NO_MATCH';
      }
    }
  };

  return visit(expression, 0);
}

function resolveOwnPropertyPath(
  root: Readonly<Record<string, AuthorizationValue>>,
  path: readonly string[],
): { found: boolean; value?: AuthorizationValue } {
  let current: AuthorizationValue | undefined = root;

  for (const part of path) {
    if (FORBIDDEN_PATH_PARTS.has(part)) {
      return { found: false };
    }
    if (
      current === null ||
      typeof current !== 'object' ||
      Array.isArray(current) ||
      !Object.prototype.hasOwnProperty.call(current, part)
    ) {
      return { found: false };
    }
    current = (current as Readonly<Record<string, AuthorizationValue>>)[part];
  }

  return { found: true, value: current };
}

function compareCondition(
  operator: 'eq' | 'neq' | 'in' | 'notIn' | 'gt' | 'gte' | 'lt' | 'lte',
  left: AuthorizationValue | undefined,
  right: AuthorizationValue | readonly AuthorizationValue[],
): boolean | null {
  if (operator === 'eq' || operator === 'neq') {
    if (Array.isArray(right) || Array.isArray(left)) {
      return null;
    }
    return operator === 'eq' ? Object.is(left, right) : !Object.is(left, right);
  }

  if (operator === 'in' || operator === 'notIn') {
    if (!Array.isArray(right) || Array.isArray(left)) {
      return null;
    }
    const included = right.some((candidate) => Object.is(candidate, left));
    return operator === 'in' ? included : !included;
  }

  if (Array.isArray(left) || Array.isArray(right)) {
    return null;
  }
  if (typeof left === 'number' && typeof right === 'number') {
    return compareOrdered(operator, left, right);
  }
  if (typeof left === 'string' && typeof right === 'string') {
    return compareOrdered(operator, left, right);
  }

  return null;
}

function compareOrdered<T extends number | string>(
  operator: 'gt' | 'gte' | 'lt' | 'lte',
  left: T,
  right: T,
): boolean {
  switch (operator) {
    case 'gt':
      return left > right;
    case 'gte':
      return left >= right;
    case 'lt':
      return left < right;
    case 'lte':
      return left <= right;
  }
}
