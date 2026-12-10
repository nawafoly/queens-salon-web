import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { payrollSettlementFingerprint as fingerprint } from "./core/payroll-settlement-identity.js";

const record = {kind:"record",salonId:"main",actorUid:"owner",operationId:"settlement-op-1",sourcePayrollEntryId:"payroll-1",direction:"addition",amountHalalas:1000,settlementMethod:"bank_transfer",settlementDate:"2026-09-01",reason:"Test reason",reference:"REF-1",note:"Test note"};
const cancel = {kind:"void",salonId:"main",actorUid:"owner",operationId:"settlement-op-2",settlementId:"settlement-1",reason:"Void reason"};

test("R1-B4-B2-B3 canonical SHA-256 fingerprint",async()=>{
  const expected=createHash("sha256").update(JSON.stringify(["payroll-settlement-v1","main","settlement-op-1","owner","record","payroll-1","addition",1000,"bank_transfer","2026-09-01","Test reason","REF-1","Test note"])).digest("hex");
  assert.equal(await fingerprint(record),expected);
  assert.match(expected,/^[0-9a-f]{64}$/);
  assert.equal(await fingerprint(Object.fromEntries(Object.entries(record).reverse())),expected);
  assert.equal(await fingerprint({...record,reason:" Test reason "}),expected);
  assert.equal(await fingerprint({...record,reference:null,note:null}),await fingerprint({...record,reference:"",note:undefined}));
});

test("R1-B4-B2-B3 every financial identity field changes fingerprint",async()=>{
  const base=await fingerprint(record);
  const variants={salonId:"other",actorUid:"other-owner",operationId:"other-op",sourcePayrollEntryId:"other-payroll",direction:"deduction",amountHalalas:1001,settlementMethod:"cash",settlementDate:"2026-09-02",reason:"Other reason",reference:"REF-2",note:"Other note"};
  for(const [key,value] of Object.entries(variants)){
    assert.notEqual(await fingerprint({...record,[key]:value}),base,key);
  }
});

test("R1-B4-B2-B3 record and void identities are distinct",async()=>{
  const base=await fingerprint(cancel);
  assert.notEqual(base,await fingerprint(record));
  for(const [key,value] of Object.entries({salonId:"other",actorUid:"other-owner",operationId:"other-op",settlementId:"other-settlement",reason:"Other reason"})){
    assert.notEqual(await fingerprint({...cancel,[key]:value}),base,key);
  }
});

test("R1-B4-B2-B3 malformed financial identities fail closed",async()=>{
  for(const amountHalalas of [0,-1,1.5,"1000",NaN,Infinity,Number.MAX_SAFE_INTEGER+1,null]) await assert.rejects(()=>fingerprint({...record,amountHalalas}),TypeError);
  for(const operationId of ["","bad key!","x".repeat(129),123,null]) await assert.rejects(()=>fingerprint({...record,operationId}),TypeError);
  for(const field of ["salonId","actorUid","sourcePayrollEntryId","reason"]) await assert.rejects(()=>fingerprint({...record,[field]:""}),TypeError);
  for(const settlementDate of ["2026-02-30","2026-13-01","bad-date",""]) await assert.rejects(()=>fingerprint({...record,settlementDate}),TypeError);
  await assert.rejects(()=>fingerprint({...record,direction:"invalid"}),TypeError);
  await assert.rejects(()=>fingerprint({...record,settlementMethod:"invalid"}),TypeError);
  await assert.rejects(()=>fingerprint({...record,kind:"unknown"}),TypeError);
  await assert.rejects(()=>fingerprint({...record,note:{}}),TypeError);
  await assert.rejects(()=>fingerprint({...cancel,settlementId:""}),TypeError);
  await assert.rejects(()=>fingerprint({...cancel,reason:""}),TypeError);
});

import { readPayrollSettlementOperation, matchesPayrollSettlementOperation, buildPayrollSettlementOperationStatement } from "./core/payroll-settlement-identity.js";

test("R1-B4-B2-B4-B durable identity matching",async()=>{
  const expected={salonId:"main",operationId:"op-1",kind:"record",settlementId:"s-1",actorUid:"owner",fingerprint:await fingerprint(record),createdAt:"2026-09-01T00:00:00Z"};
  const statement=buildPayrollSettlementOperationStatement(expected);
  assert.deepEqual(statement.params,[expected.salonId,expected.operationId,expected.kind,expected.settlementId,expected.actorUid,expected.fingerprint,expected.createdAt]);
  assert.match(statement.sql,/^INSERT INTO payroll_historical_settlement_operations/);
  const row=Object.fromEntries(["salon_id","operation_id","operation_kind","settlement_id","actor_uid","request_fingerprint","created_at"].map((key,i)=>[key,statement.params[i]]));
  assert.equal(matchesPayrollSettlementOperation(row,expected),true);
  for(const key of ["salon_id","operation_id","operation_kind","settlement_id","actor_uid","request_fingerprint"]){
    assert.equal(matchesPayrollSettlementOperation({...row,[key]:"different"},expected),false,key);
  }
  assert.equal(matchesPayrollSettlementOperation(null,expected),false);
  const db={prepare(sql){assert.match(sql,/WHERE salon_id = \? AND operation_id = \?/);return {bind(...args){assert.deepEqual(args,["main","op-1"]);return {first:async()=>row};}};}};
  assert.deepEqual(await readPayrollSettlementOperation(db,"main","op-1"),row);
  for(const [key,value] of Object.entries({salonId:"",operationId:"bad key!",kind:"unknown",settlementId:"",actorUid:"",fingerprint:"invalid",createdAt:""})){
    assert.throws(()=>buildPayrollSettlementOperationStatement({...expected,[key]:value}),TypeError);
  }
  console.log("VERIFIED_SETTLEMENT_OPERATION_IDENTITY_TOOLS");
});

test("R1-B5-C3 atomic settlement completion",async()=>{
  const assert=(await import("node:assert/strict")).default;
  const {payrollSettlementCompletionStatements}=await import("./core/payroll-settlement-identity.js");
  const execution=Object.freeze({salonId:"main",operationId:"settlement-op",actorUid:"owner",fingerprint:"a".repeat(64),requestId:"request-1",executionToken:"executor-1"});
  const identity=Object.freeze({salonId:"main",operationId:"settlement-op",actorUid:"owner",settlementId:"settlement-1",kind:"record",fingerprint:"b".repeat(64)});
  assert.deepEqual(payrollSettlementCompletionStatements(undefined,identity),[]);
  for(const kind of ["record","void"]){
    const statements=payrollSettlementCompletionStatements(execution,{...identity,kind});
    assert.equal(statements.length,2);
    assert.match(statements[0].sql,/UPDATE core_idempotency_operations/);
    assert.equal(statements[0].params[0],200);
    assert.deepEqual(JSON.parse(statements[0].params[1]),{ok:true,receipt:{version:"payroll-settlement-receipt-v1",salonId:"main",operationId:"settlement-op",settlementId:"settlement-1",actorUid:"owner",kind,fingerprint:"b".repeat(64)}});
    assert.deepEqual(statements[0].params.slice(-4),["main","settlement-op","a".repeat(64),"executor-1"]);
    assert.match(statements[1].sql,/WHERE changes\(\) <> 1/);
    assert.ok(!statements[0].params[1].includes(execution.executionToken));
    console.log("VERIFIED_ATOMIC_SETTLEMENT_RECEIPT:",kind);
  }
  const cases=[
    ["missing-identity",execution,null],
    ["wrong-tenant",execution,{...identity,salonId:"other"}],
    ["wrong-operation",execution,{...identity,operationId:"other-op"}],
    ["wrong-actor",execution,{...identity,actorUid:"other-owner"}],
    ["wrong-kind",execution,{...identity,kind:"update"}],
    ["missing-settlement",execution,{...identity,settlementId:""}],
    ["invalid-domain-fingerprint",execution,{...identity,fingerprint:"invalid"}],
    ["invalid-request-fingerprint",{...execution,fingerprint:"invalid"},identity],
    ["missing-execution-token",{...execution,executionToken:""},identity],
    ["missing-request-id",{...execution,requestId:""},identity],
    ["invalid-operation-id",{...execution,operationId:"bad key"},{...identity,operationId:"bad key"}],
  ];
  for(const [label,context,operation] of cases){
    assert.throws(()=>payrollSettlementCompletionStatements(context,operation),/payroll_settlement_identity:|core_idempotency:/);
    console.log("VERIFIED_ATOMIC_COMPLETION_REJECTION:",label);
  }
  console.log("VERIFIED_ATOMIC_COMPLETION_REJECTIONS: 11/11");
});
