import { QueryRunner } from 'typeorm';

import { ProtectRecordMetadataReferences1710000003000 } from '../migrations/1710000003000-ProtectRecordMetadataReferences';

describe('ProtectRecordMetadataReferences1710000003000', () => {
  it('refuses to install metadata foreign keys over orphaned record schemas', async () => {
    const query = jest
      .fn()
      .mockResolvedValueOnce([{ count: 1 }])
      .mockResolvedValueOnce([{ count: 0 }]);
    const queryRunner = { query } as unknown as QueryRunner;

    await expect(
      new ProtectRecordMetadataReferences1710000003000().up(queryRunner),
    ).rejects.toThrow('Orphaned record schema state exists');
    expect(query).toHaveBeenCalledTimes(2);
  });

  it('adds both workspace-composite foreign keys when record schema state is clean', async () => {
    const query = jest
      .fn()
      .mockResolvedValueOnce([{ count: 0 }])
      .mockResolvedValueOnce([{ count: 0 }])
      .mockResolvedValue(undefined);
    const queryRunner = { query } as unknown as QueryRunner;

    await expect(
      new ProtectRecordMetadataReferences1710000003000().up(queryRunner),
    ).resolves.toBeUndefined();
    expect(query).toHaveBeenCalledTimes(4);
    expect(String(query.mock.calls[2]?.[0])).toContain(
      'fk_solvia_record_schema_state_object_workspace',
    );
    expect(String(query.mock.calls[3]?.[0])).toContain(
      'fk_solvia_record_relation_state_relation_workspace',
    );
  });
});
