import { Argon2idPasswordHasher } from './argon2id-password-hasher';

describe('Argon2idPasswordHasher', () => {
  it('hashes and verifies passwords using Argon2id with rehash detection', async () => {
    const hasher = await Argon2idPasswordHasher.create({
      memoryCost: 1024,
      timeCost: 1,
      parallelism: 1,
    });
    const hash = await hasher.hash('a secure test passphrase');

    expect(hash).toMatch(/^\$argon2id\$/);
    await expect(hasher.verify('a secure test passphrase', hash)).resolves.toBe(
      true,
    );
    await expect(hasher.verify('wrong password', hash)).resolves.toBe(false);
    expect(hasher.needsRehash(hash)).toBe(false);
    await expect(
      hasher.verifyDummy('arbitrary input'),
    ).resolves.toBeUndefined();

    const strongerPolicy = await Argon2idPasswordHasher.create({
      memoryCost: 2048,
      timeCost: 2,
      parallelism: 1,
    });
    expect(strongerPolicy.needsRehash(hash)).toBe(true);
  });
});
