import { type MetadataScope } from '../domain/metadata.types';
import { type MetadataTransaction } from './metadata.repository';

export const METADATA_AUTHORIZATION = Symbol('METADATA_AUTHORIZATION');

export type MetadataAuthorizationAction =
  | 'metadata.object.list'
  | 'metadata.object.create'
  | 'metadata.object.read'
  | 'metadata.object.update'
  | 'metadata.object.delete'
  | 'metadata.field.list'
  | 'metadata.field.create'
  | 'metadata.field.read'
  | 'metadata.field.update'
  | 'metadata.field.delete'
  | 'metadata.relation.list'
  | 'metadata.relation.create'
  | 'metadata.relation.read'
  | 'metadata.relation.update'
  | 'metadata.relation.delete'
  | 'metadata.system.register';

export type MetadataAuthorizationResourceType =
  | 'metadata-object'
  | 'metadata-field'
  | 'metadata-relation';

export type MetadataAuthorizationRequest = {
  principal: unknown;
  scope: MetadataScope;
  action: MetadataAuthorizationAction;
  resource: {
    type: MetadataAuthorizationResourceType;
    id?: string;
  };
};

export interface MetadataAuthorizationPort {
  execute<T>(
    requests: readonly MetadataAuthorizationRequest[],
    operation: (transaction: MetadataTransaction) => Promise<T>,
  ): Promise<T>;
}
