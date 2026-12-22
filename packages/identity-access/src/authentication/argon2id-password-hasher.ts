import { randomBytes } from 'node:crypto';

import * as argon2 from 'argon2';

import { PasswordHasher } from './authentication.ports';

export type Argon2idPolicy = {
  memoryCost: number;
  timeCost: number;
  parallelism: number;
};

const DEFAULT_POLICY: Argon2idPolicy = {
  memoryCost: 65_536,
  timeCost: 3,
  parallelism: 4,
};

export class Argon2idPasswordHasher implements PasswordHasher {
  private constructor(
    private readonly policy: Argon2idPolicy,
    private readonly dummyHash: string,
  ) {}

  static async create(
    policy: Argon2idPolicy = DEFAULT_POLICY,
  ): Promise<Argon2idPasswordHasher> {
    const dummyHash = await argon2.hash(randomBytes(32), {
      ...policy,
      type: argon2.argon2id,
    });
    return new Argon2idPasswordHasher({ ...policy }, dummyHash);
  }

  async hash(password: string): Promise<string> {
    return await argon2.hash(password, {
      ...this.policy,
      type: argon2.argon2id,
    });
  }

  async verify(password: string, passwordHash: string): Promise<boolean> {
    if (!passwordHash) {
      return false;
    }
    return await argon2.verify(passwordHash, password);
  }

  needsRehash(passwordHash: string): boolean {
    return argon2.needsRehash(passwordHash, this.policy);
  }

  async verifyDummy(password: string): Promise<void> {
    await argon2.verify(this.dummyHash, password);
  }
}
