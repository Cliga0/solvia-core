import { CustomScalar, Scalar } from '@nestjs/graphql';
import { ValueNode, valueFromASTUntyped } from 'graphql';

@Scalar('JSON', () => GraphQLJsonScalar)
export class GraphQLJsonScalar implements CustomScalar<unknown, unknown> {
  description =
    'Arbitrary JSON value used by metadata-driven record operations';

  serialize(value: unknown): unknown {
    return value;
  }

  parseValue(value: unknown): unknown {
    return value;
  }

  parseLiteral(ast: ValueNode): unknown {
    return valueFromASTUntyped(ast);
  }
}
