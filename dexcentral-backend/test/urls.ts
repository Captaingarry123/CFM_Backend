const ADMIN_URL = process.env.TEST_ADMIN_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';

export function testUrls() {
  const u = new URL(ADMIN_URL);
  const host = `${u.hostname}:${u.port || 5432}`;
  return {
    owner: `postgres://dexcentral_owner:test_owner@${host}/dexcentral_test`,
    app: `postgres://dexcentral_app:test_app@${host}/dexcentral_test`,
  };
}
