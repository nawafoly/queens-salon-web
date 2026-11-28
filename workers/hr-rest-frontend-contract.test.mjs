
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";

// Execute the actual production functions extracted from
// their TypeScript AST, without Firebase or network access.

function compileFunctions(file,names) {
  const source=fs.readFileSync(
    new URL("../"+file,import.meta.url),
    "utf8"
  );

  const ast=ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx")
      ? ts.ScriptKind.TSX
      : ts.ScriptKind.TS
  );

  assert.equal(ast.parseDiagnostics.length,0);

  const declarations=names.map(name=>{
    const matches=ast.statements.filter(
      node=>ts.isFunctionDeclaration(node) &&
        node.name?.text===name
    );

    assert.equal(matches.length,1,name);

    return matches[0].getText(ast);
  });

  const code=ts.transpileModule(
    declarations.join("\n"),
    {
      compilerOptions:{
        target:ts.ScriptTarget.ES2022,
        module:ts.ModuleKind.None
      }
    }
  ).outputText;

  return vm.runInThisContext(
    "(function(){\n"+
    code+
    "\nreturn {"+names.join(",")+"};\n})()"
  );
}

const {
  parseWeeklyRestRescheduling:parse,
  parseWeeklyRestReschedulingResult:result
}=compileFunctions(
  "src/services/CoreHrService.ts",
  [
    "camel",
    "validRestResponseIdentity",
    "validRestResponseDate",
    "parseWeeklyRestRescheduling",
    "parseWeeklyRestReschedulingResult"
  ]
);

const {
  restReschedulingReviewState:review,
  restReschedulingFinanceState:finance
}=compileFunctions(
  "src/pages/dashboardEmployees/AttendanceSection.tsx",
  [
    "restReschedulingReviewState",
    "restReschedulingFinanceState"
  ]
);

function operation(overrides={}) {
  return {
    id:"rest-op",
    salon_id:"main",
    employee_id:"employee-a",
    status:"cancelled",
    original_rest_date:"2026-11-22",
    replacement_rest_date:"2026-11-23",
    rest_review_checked:1,
    rest_review_event_id:"event-a",
    rest_review_status:"pending_review",
    rest_review_event_status:"open",
    rest_review_worked_minutes:480,
    rest_review_substitute_minutes:0,
    ...overrides
  };
}

function payload(overrides={}) {
  return {
    operation:operation(),
    operationStateFresh:true,
    idempotent:false,
    reconciliation:{
      status:"completed",
      financeCompleted:true,
      operationCount:4,
      completedCount:4
    },
    ...overrides
  };
}

const parsed=(raw=operation())=>
  parse(raw,"employee-a","rest-op");

const parsedResult=(raw=payload())=>
  result(raw,"employee-a","rest-op","cancelled");

test("G2 canonical pending compensation remains visible",()=>{
  const value=parsed();

  assert.equal(review(value),"pending_review");
  assert.equal(value.restReviewWorkedMinutes,480);
});

test("G2 completed finance does not imply fulfilled compensation",()=>{
  const value=parsedResult();

  assert.equal(value.reconciliation.financeCompleted,true);
  assert.equal(review(value.operation),"pending_review");
});

test("G2 explicitly checked absent event is distinct from unknown",()=>{
  const value=parsed(operation({
    rest_review_event_id:null,
    rest_review_status:null,
    rest_review_event_status:null,
    rest_review_worked_minutes:null,
    rest_review_substitute_minutes:null
  }));

  assert.equal(review(value),"no_event");
});

test("G2 active operation cannot expose cancelled compensation state",()=>{
  const value=parsed(operation({
    status:"active"
  }));

  assert.equal(value.restReviewChecked,0);
  assert.equal(review(value),"unknown");
});

test("G2 foreign employee evidence is rejected",()=>{
  assert.throws(
    ()=>parsed(operation({
      employee_id:"employee-b"
    })),
    /response_scope_mismatch/
  );
});

test("G2 foreign operation evidence is rejected",()=>{
  assert.throws(
    ()=>parsed(operation({
      id:"another-operation"
    })),
    /response_scope_mismatch/
  );
});

test("G2 non-string operation identity cannot enter history",()=>{
  for(const id of [42,{},[],true,"","  "]) {
    assert.throws(
      ()=>parse(
        operation({id}),
        "employee-a"
      ),
      /response_scope_mismatch/
    );
  }
});

test("G2 invalid calendar dates cannot enter history",()=>{
  for(const date of [
    "2026-02-30",
    "2026-11-31",
    "2026-13-01",
    "2026-11-2",
    "invalid",
    20261122,
    {}
  ]) {
    assert.throws(
      ()=>parsed(operation({
        original_rest_date:date
      })),
      /response_scope_mismatch/
    );
  }
});

test("G2 identical dates are rejected",()=>{
  assert.throws(
    ()=>parsed(operation({
      replacement_rest_date:"2026-11-22"
    })),
    /response_scope_mismatch/
  );
});

test("G2 valid leap-day evidence remains compatible",()=>{
  const value=parsed(operation({
    original_rest_date:"2028-02-29",
    replacement_rest_date:"2028-03-01"
  }));

  assert.equal(
    value.originalRestDate,
    "2028-02-29"
  );
});

test("G2 missing compensation evidence never becomes no event",()=>{
  const raw=operation();

  delete raw.rest_review_event_id;

  assert.equal(
    review(parsed(raw)),
    "unknown"
  );
});

test("G2 conflicting null event evidence remains unknown",()=>{
  assert.equal(
    review(parsed(operation({
      rest_review_event_id:null
    }))),
    "unknown"
  );
});

test("G2 malformed compensation minutes remain unknown",()=>{
  for(const minutes of [
    -1,1.5,NaN,Infinity,
    Number.MAX_SAFE_INTEGER+1,
    "480",null,{}
  ]) {
    assert.equal(
      review(parsed(operation({
        rest_review_worked_minutes:minutes
      }))),
      "unknown"
    );
  }
});

test("G2 malformed substitute rest minutes remain unknown",()=>{
  for(const minutes of [
    -1,1.5,NaN,Infinity,
    "1440",undefined
  ]) {
    assert.equal(
      review(parsed(operation({
        rest_review_substitute_minutes:minutes
      }))),
      "unknown"
    );
  }
});

test("G2 unknown restoration status cannot appear fulfilled",()=>{
  assert.equal(
    review(parsed(operation({
      rest_review_status:"unexpected"
    }))),
    "unknown"
  );
});

test("G2 supported compensation statuses remain independent",()=>{
  for(const status of [
    "pending_review",
    "owed",
    "scheduled",
    "fulfilled"
  ]) {
    assert.equal(
      review(parsed(operation({
        rest_review_status:status
      }))),
      status
    );
  }
});

test("G2 stale completed response cannot establish completion",()=>{
  const value=parsedResult(payload({
    operationStateFresh:false
  }));

  assert.equal(
    value.reconciliation.financeCompleted,
    false
  );

  assert.equal(
    review(value.operation),
    "unknown"
  );
});

test("G2 string freshness is not trusted",()=>{
  const value=parsedResult(payload({
    operationStateFresh:"true"
  }));

  assert.equal(value.operationStateFresh,false);

  assert.equal(
    value.reconciliation.financeCompleted,
    false
  );
});

test("G2 pending finance with valid evidence stays pending",()=>{
  const value=parsedResult(payload({
    reconciliation:{
      status:"recovery_pending",
      financeCompleted:false,
      operationCount:4,
      completedCount:2
    }
  }));

  assert.equal(
    value.reconciliation.status,
    "recovery_pending"
  );

  assert.equal(
    value.reconciliation.financeCompleted,
    false
  );
});

test("G2 explicit financial review is preserved",()=>{
  const value=parsedResult(payload({
    reconciliation:{
      status:"needs_attention",
      financeCompleted:false,
      operationCount:4,
      completedCount:2
    }
  }));

  assert.equal(
    value.reconciliation.status,
    "needs_attention"
  );
});

test("G2 unknown financial status requires attention",()=>{
  const value=parsedResult(payload({
    reconciliation:{
      status:"unexpected",
      financeCompleted:false,
      operationCount:4,
      completedCount:2
    }
  }));

  assert.equal(
    value.reconciliation.status,
    "needs_attention"
  );
});

test("G2 impossible finance counts cannot become completion",()=>{
  for(const counts of [
    {operationCount:3,completedCount:3},
    {operationCount:4,completedCount:5},
    {operationCount:4,completedCount:-1},
    {operationCount:4,completedCount:1.5},
    {operationCount:4,completedCount:"4"}
  ]) {
    const value=parsedResult(payload({
      reconciliation:{
        status:"completed",
        financeCompleted:true,
        ...counts
      }
    }));

    assert.equal(
      value.reconciliation.financeCompleted,
      false
    );

    assert.equal(
      value.reconciliation.status,
      "needs_attention"
    );
  }
});

test("G2 contradictory pending completion flag requires review",()=>{
  const value=parsedResult(payload({
    reconciliation:{
      status:"recovery_pending",
      financeCompleted:true,
      operationCount:4,
      completedCount:4
    }
  }));

  assert.equal(
    value.reconciliation.status,
    "needs_attention"
  );
});

test("G2 missing finance metadata on fresh state requires review",()=>{
  for(const reconciliation of [
    undefined,null,[],{},42
  ]) {
    const value=parsedResult(payload({
      reconciliation
    }));

    assert.equal(
      value.reconciliation.status,
      "needs_attention"
    );

    assert.equal(
      value.reconciliation.financeCompleted,
      false
    );
  }
});

test("G2 contradictory operation status clears compensation evidence",()=>{
  const value=parsedResult(payload({
    operation:operation({status:"active"})
  }));

  assert.equal(
    value.reconciliation.status,
    "needs_attention"
  );

  assert.equal(
    review(value.operation),
    "unknown"
  );
});

test("G2 malformed mutation result fails explicitly",()=>{
  for(const raw of [null,undefined,[],42]) {
    assert.throws(
      ()=>result(raw,"employee-a","rest-op","cancelled"),
      /invalid_response/
    );
  }
});

test("G2 display finance accepts exact completed evidence",()=>{
  for(const [status,count] of [
    ["active",2],
    ["cancelled",4]
  ]) {
    assert.equal(finance({
      status,
      financeOperationCount:count,
      financeCompletedCount:count,
      financeReviewCount:0
    }),"completed");
  }
});

test("G2 display finance refuses unknown operation status",()=>{
  assert.equal(finance({
    status:"unexpected",
    financeOperationCount:2,
    financeCompletedCount:2,
    financeReviewCount:0
  }),"review");
});

test("G2 display finance rejects inconsistent counters",()=>{
  for(const overrides of [
    {financeOperationCount:3},
    {financeCompletedCount:5},
    {financeReviewCount:1},
    {financeCompletedCount:"4"},
    {financeReviewCount:-1}
  ]) {
    assert.equal(finance({
      status:"cancelled",
      financeOperationCount:4,
      financeCompletedCount:4,
      financeReviewCount:0,
      ...overrides
    }),"review");
  }
});

test("G2 display review rejects malformed direct evidence",()=>{
  const valid=parsed();

  for(const overrides of [
    {restReviewEventId:undefined},
    {restReviewEventId:""},
    {restReviewEventId:42},
    {restReviewWorkedMinutes:1.5},
    {restReviewEventStatus:null},
    {restReviewSubstituteMinutes:-1}
  ]) {
    assert.equal(
      review({...valid,...overrides}),
      "unknown"
    );
  }
});



test("G22 undefined reaches the actual parser unchanged",()=>{
  assert.throws(
    ()=>result(
      undefined,
      "employee-a",
      "rest-op",
      "cancelled"
    ),
    /invalid_response/
  );
});

test("G22 conflicting employee aliases are rejected",()=>{
  assert.throws(
    ()=>parsed(operation({
      employeeId:"foreign-employee"
    })),
    /conflicting_response_evidence/
  );
});

test("G22 conflicting employee evidence is rejected in either field order",()=>{
  assert.throws(
    ()=>parsed({
      employeeId:"foreign-employee",
      ...operation()
    }),
    /conflicting_response_evidence/
  );
});

test("G22 matching identity aliases remain compatible",()=>{
  const value=parsed(operation({
    employeeId:"employee-a",
    salonId:"main"
  }));

  assert.equal(value.employeeId,"employee-a");
  assert.equal(value.salonId,"main");
});

test("G22 conflicting salon evidence is rejected",()=>{
  assert.throws(
    ()=>parsed(operation({
      salonId:"foreign-salon"
    })),
    /conflicting_response_evidence/
  );
});

test("G22 conflicting date evidence is rejected",()=>{
  for(const overrides of [
    {originalRestDate:"2026-11-20"},
    {replacementRestDate:"2026-11-25"}
  ]) {
    assert.throws(
      ()=>parsed(operation(overrides)),
      /conflicting_response_evidence/
    );
  }
});

test("G22 conflicting financial counters cannot establish completion",()=>{
  for(const overrides of [
    {
      finance_operation_count:3,
      financeOperationCount:4
    },
    {
      finance_completed_count:2,
      financeCompletedCount:4
    },
    {
      finance_review_count:1,
      financeReviewCount:0
    }
  ]) {
    assert.throws(
      ()=>parsed(operation(overrides)),
      /conflicting_response_evidence/
    );
  }
});

test("G22 conflicting compensation status cannot become fulfilled",()=>{
  assert.throws(
    ()=>parsed(operation({
      restReviewStatus:"fulfilled"
    })),
    /conflicting_response_evidence/
  );
});

test("G22 conflicting review event identity is rejected",()=>{
  assert.throws(
    ()=>parsed(operation({
      restReviewEventId:"foreign-event"
    })),
    /conflicting_response_evidence/
  );
});

test("G22 conflicting worked minutes cannot change entitlement evidence",()=>{
  assert.throws(
    ()=>parsed(operation({
      restReviewWorkedMinutes:1440
    })),
    /conflicting_response_evidence/
  );
});

test("G22 conflicting timestamps are rejected",()=>{
  assert.throws(
    ()=>parsed(operation({
      updated_at:"2026-11-28T10:00:00.000Z",
      updatedAt:"2026-11-28T11:00:00.000Z"
    })),
    /conflicting_response_evidence/
  );
});

test("G22 matching compensation evidence remains pending review",()=>{
  const value=parsed(operation({
    restReviewChecked:1,
    restReviewEventId:"event-a",
    restReviewStatus:"pending_review",
    restReviewEventStatus:"open",
    restReviewWorkedMinutes:480,
    restReviewSubstituteMinutes:0
  }));

  assert.equal(review(value),"pending_review");
  assert.equal(value.restReviewWorkedMinutes,480);
});
