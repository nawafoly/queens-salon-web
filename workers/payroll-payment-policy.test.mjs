import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { getPayrollPaymentPolicy, setPayrollPaymentPolicy, upsertSetting } from './core/repositories/settings.js';

test('payment policy is tenant scoped, private, validated and defaults to two steps', async () => {
  const sqlite = new DatabaseSync(':memory:');
  try {
    sqlite.exec(`CREATE TABLE salon_settings (salon_id TEXT, setting_key TEXT, value_json TEXT,
      visibility TEXT, updated_by_uid TEXT, updated_at TEXT, PRIMARY KEY(salon_id, setting_key))`);
    const db = { prepare(sql) { return { bind(...args) { return {
      first: async () => sqlite.prepare(sql).get(...args) ?? null,
      run: async () => sqlite.prepare(sql).run(...args),
    }; } }; } };
    assert.equal((await getPayrollPaymentPolicy(db, 'main')).mode, 'two_step');
    assert.equal((await setPayrollPaymentPolicy(db, 'main', 'direct', {uid:'owner'})).mode, 'direct');
    assert.equal((await getPayrollPaymentPolicy(db, 'other')).mode, 'two_step');
    await assert.rejects(setPayrollPaymentPolicy(db, 'main', 'invalid', {}), /invalid_payment_mode/);
    await assert.rejects(upsertSetting(db, 'main', 'payroll.payment_mode', {value:'direct', visibility:'public'}), /must_be_private/);
    assert.equal(sqlite.prepare('SELECT visibility FROM salon_settings').get().visibility, 'private');
    assert.equal((await getPayrollPaymentPolicy(db, 'main')).mode, 'direct');
    assert.equal((await setPayrollPaymentPolicy(db, 'main', 'two_step', {uid:'owner'})).mode, 'two_step');
  } finally { sqlite.close(); }
});
