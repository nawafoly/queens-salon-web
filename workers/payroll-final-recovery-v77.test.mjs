import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {saveHistoricalPayrollSettings} from './core/repositories/payroll-historical-settings.js';
const valid={salonId:'main',employeeId:'e',payrollMonth:'2026-12',actorUid:'a',expectedRevision:0,amounts:{base_salary_halalas:200000,housing_allowance_halalas:0,transportation_allowance_halalas:0,other_allowances_halalas:0},correctionReason:'valid reason'};
test('invalid reason and salary fail before preparing a write',async()=>{
 const db={prepare(){assert.fail('unexpected write preparation')}};
 for(const [input,code] of [[{...valid,correctionReason:'x'},'historical_reason_required'],[{...valid,amounts:{...valid.amounts,base_salary_halalas:-1}},'historical_salary_invalid']]) {
  await assert.rejects(saveHistoricalPayrollSettings(db,input),e=>e.status===400 && e.message.includes(code));
 }
});
test('modal keeps ambiguous and revision conflicts locked',()=>{
 const s=readFileSync(new URL('../src/pages/payroll/HistoricalPayrollSettingsModal.tsx',import.meta.url),'utf8');
 const b=s.slice(s.indexOf('} catch (saveError)'),s.indexOf('uncertainWriteRef.current = true;',s.indexOf('} catch (saveError)')));
 assert.match(b,/saveError.status === 400/); assert.match(b,/!correctionSavedRef.current/); assert.doesNotMatch(b,/historical_revision_invalid|write_outcome_unknown/);
});
test('dashboard bridge is read-only and explicitly tenant fenced',()=>{
 const s=readFileSync(new URL('./core/index.js',import.meta.url),'utf8');
 const b=s.slice(s.indexOf('// The combined Core deployment'),s.indexOf('const startedAt = Date.now();',s.indexOf('// The combined Core deployment')));
 assert.match(b,/\["GET", "OPTIONS"\]/); assert.match(b,/cleanText\(env.ATTENDANCE_DB_SALON_ID\) === cleanText\(env.SALON_ID\)/); assert.match(b,/attendanceWorker.fetch\(request, env\)/);
});
