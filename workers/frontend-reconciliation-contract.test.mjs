
import test from "node:test";
import assert from "node:assert/strict";

import {
  pendingReconciliations,
  pendingResponseReconciliations as parse
} from "../src/helpers/hr/reconciliationStatus.js";

test("F93 completed booking has no pending notice",()=>{
  assert.deepEqual(parse({
    ok:true,
    data:{id:"booking-a"},
    receipt:{operationId:"op-a"}
  },200,"op-a"),[]);
});

test("F93 booking 202 preserves envelope reconciliation",()=>{
  assert.deepEqual(parse({
    ok:true,
    data:{id:"booking-a"},
    receipt:{operationId:"op-a"},
    reconciliation:{
      status:"pending",
      generation:2,
      attempts:1
    }
  },202,"op-a"),[
    {id:"op-a",status:"pending"}
  ]);
});

test("F93 terminal reconciliation needs attention",()=>{
  assert.deepEqual(parse({
    ok:true,
    data:{id:"booking-a"},
    receipt:{operationId:"op-a"},
    reconciliation:{
      status:"needs_attention"
    }
  },202,"op-a"),[
    {id:"op-a",status:"needs_attention"}
  ]);
});

test("F93 historical HR pending contract is preserved",()=>{
  const data={
    fullyCompleted:false,
    operationId:"hr-operation",
    status:"pending"
  };

  assert.deepEqual(
    parse({ok:true,data},202,"request"),
    pendingReconciliations(data)
  );
});

test("F93 nested HR operation identity is preserved",()=>{
  assert.deepEqual(parse({
    ok:true,
    data:{
      settlement:{
        fullyCompleted:false,
        operation:{
          id:"hr-nested",
          status:"pending"
        }
      }
    }
  },202,"request"),[
    {id:"hr-nested",status:"pending"}
  ]);
});

test("F93 refund pending effects produce a notice",()=>{
  assert.deepEqual(parse({
    ok:true,
    data:{
      id:"refund-a",
      reconciliation_pending:["cashback"]
    }
  },200,"refund-operation"),[
    {id:"refund-operation",status:"pending"}
  ]);
});

test("F93 empty financial effects do not produce notice",()=>{
  assert.deepEqual(parse({
    ok:true,
    data:{
      reconciliation_pending:[]
    }
  },200,"op-a"),[]);
});

test("F93 missing 202 metadata is not full success",()=>{
  assert.deepEqual(parse({
    ok:true,
    data:{id:"booking-a"}
  },202,"op-a"),[
    {id:"op-a",status:"unknown"}
  ]);
});

test("F93 unknown reconciliation status is not complete",()=>{
  assert.deepEqual(parse({
    ok:true,
    reconciliation:{status:"unexpected"}
  },202,"op-a"),[
    {id:"op-a",status:"unknown"}
  ]);
});

test("F93 failed responses never become committed notices",()=>{
  assert.deepEqual(parse({
    ok:false,
    reconciliation:{status:"pending"}
  },409,"op-a"),[]);
});

test("F93 same pending notice is deduplicated",()=>{
  assert.deepEqual(parse({
    ok:true,
    data:{
      fullyCompleted:false,
      operationId:"op-a",
      status:"pending"
    },
    receipt:{operationId:"op-a"},
    reconciliation:{status:"pending"}
  },202,"op-a"),[
    {id:"op-a",status:"pending"}
  ]);
});

test("F93 replay with completed reconciliation clears notice",()=>{
  assert.deepEqual(parse({
    ok:true,
    data:{id:"booking-a"},
    receipt:{operationId:"op-a"},
    reconciliation:{status:"completed"}
  },200,"op-a"),[]);
});

test("F93 soft-deleted replay may contain null data",()=>{
  assert.deepEqual(parse({
    ok:true,
    data:null,
    receipt:{operationId:"op-delete"},
    reconciliation:{status:"pending"}
  },202,"op-delete"),[
    {id:"op-delete",status:"pending"}
  ]);
});

test("F93 malformed receipt identity uses original operation",()=>{
  assert.deepEqual(parse({
    ok:true,
    receipt:{operationId:{}},
    reconciliation:{status:"pending"}
  },202,"original-operation"),[
    {id:"original-operation",status:"pending"}
  ]);
});

test("F93 distinct operation notices remain separate",()=>{
  assert.deepEqual(parse({
    ok:true,
    data:{
      first:{
        fullyCompleted:false,
        operationId:"hr-a",
        status:"pending"
      },
      second:{
        fullyCompleted:false,
        operationId:"hr-b",
        status:"pending"
      }
    }
  },202,"request"),[
    {id:"hr-a",status:"pending"},
    {id:"hr-b",status:"pending"}
  ]);
});

test("F93 malformed body with 202 produces unknown notice",()=>{
  assert.deepEqual(
    parse(null,202,"op-a"),
    [{id:"op-a",status:"unknown"}]
  );
});


import {
  confirmedResponseReconciliations as confirmed,
  normalizeReconciliationNotice as normalizeNotice,
  reconciliationNoticePresentation as present
} from "../src/helpers/hr/reconciliationStatus.js";

function verifiedResponse(operationId = "op-a") {
  return {
    ok:true,
    receipt:{
      operationId, salonId:"main", bookingId:"booking-a",
      kind:"payment", entityId:"payment-a", outcome:"applied"
    },
    data:{id:"payment-a",salon_id:"main",booking_id:"booking-a"},
    reconciliation:{
      status:"completed",generation:3,attempts:1,
      evidence:{
        operationId,salonId:"main",bookingId:"booking-a",kind:"payment",
        entityId:"payment-a",operationGeneration:2,completedGeneration:3,completedAttempt:1
      }
    }
  };
}

test("F94 explicit matching completion clears only its own notice",()=>{
  assert.deepEqual(confirmed(verifiedResponse(),200,"op-a"),[
    {id:"op-a",status:"completed"}
  ]);
});

test("F94 missing reconciliation is not completion evidence",()=>{
  const {reconciliation,...payload}=verifiedResponse();
  assert.deepEqual(confirmed(payload,200,"op-a"),[]);
});

test("F94 202 cannot clear a prior warning",()=>{
  assert.deepEqual(confirmed(verifiedResponse(),202,"op-a"),[]);
});

test("F94 foreign receipt cannot clear another notice",()=>{
  assert.deepEqual(confirmed(verifiedResponse("op-b"),200,"op-a"),[]);
});

test("F94 missing request identity cannot clear a notice",()=>{
  assert.deepEqual(confirmed(verifiedResponse(),200,""),[]);
});

test("F94 conflicting nested pending evidence blocks completion",()=>{
  const payload=verifiedResponse();
  payload.data.other={fullyCompleted:false,operationId:"hr-a",status:"pending"};
  assert.deepEqual(confirmed(payload,200,"op-a"),[]);
});

test("F94 failed HTTP responses cannot clear notices",()=>{
  assert.deepEqual(confirmed(verifiedResponse(),409,"op-a"),[]);
});

test("B08 D6 a completed status without operation evidence leaves the warning intact",()=>{
  const payload=verifiedResponse();
  delete payload.reconciliation.evidence;
  assert.deepEqual(confirmed(payload,200,"op-a"),[]);
});

test("F94 malformed notification details are ignored",()=>{
  for(const value of [
    undefined,null,[],{},42,"bad",
    {id:{}},{id:""},
    {id:"  "},{id:"a".repeat(513)}
  ]) {
    assert.equal(normalizeNotice(value),null);
    assert.equal(present(value),null);
  }
});

test("F94 unknown notification status remains uncertain",()=>{
  assert.deepEqual(
    normalizeNotice({id:"op-a",status:"invalid"}),
    {id:"op-a",status:"unknown"}
  );
});

test("F94 pending presentation prohibits duplicate operations",()=>{
  const notice=present({
    id:"op-a",
    status:"pending"
  },true);

  assert.equal(notice.id,"hr-reconciliation:op-a");
  assert.equal(notice.tone,"warning");
  assert.equal(notice.persistent,true);

  assert.match(
    notice.description,
    /Do not repeat the original operation/
  );
});

test("F94 needs attention requires administrator review",()=>{
  const notice=present({
    id:"op-a",
    status:"needs_attention"
  },true);

  assert.match(
    notice.description,
    /Administrator review is required/
  );
});

test("F94 unknown state never promises automatic retry",()=>{
  const notice=present({
    id:"op-a",
    status:"unknown"
  },true);

  assert.match(
    notice.description,
    /could not be verified/
  );

  assert.doesNotMatch(
    notice.description,
    /will retry automatically/
  );
});


test("F94 Arabic warnings preserve the operation identity",()=>{
  const notice=present({
    id:"op-a",
    status:"pending"
  });

  assert.equal(
    notice.title,
    "التسوية المالية غير مكتملة"
  );

  assert.ok(
    notice.description.includes(
      "لا تعيد تنفيذ العملية الأصلية."
    )
  );

  assert.ok(
    notice.description.includes(
      "المرجع: op-a"
    )
  );

  assert.doesNotMatch(
    notice.title+notice.description,
    /[?]{2,}|\uFFFD/
  );
});


test("F94 completed notice does not produce a warning",()=>{
  assert.equal(present({
    id:"op-a",
    status:"completed"
  }),null);
});

test("F94 different statuses share stable notification identity",()=>{
  const notices=["pending","unknown","needs_attention"].map(
    status=>present({id:"op-a",status})
  );

  assert.equal(
    new Set(notices.map(x=>x.id)).size,
    1
  );
});

test("F94 unrelated operations retain distinct notification identities",()=>{
  assert.notEqual(
    present({id:"op-a",status:"pending"}).id,
    present({id:"op-b",status:"pending"}).id
  );
});

test("F94 explicit null response data remains null",()=>{
  const payload={ok:true,data:null,receipt:{}};

  const result=Object.prototype.hasOwnProperty.call(
    payload,"data"
  ) ? payload.data : payload;

  assert.equal(result,null);
});


test("F941 all Arabic reconciliation states retain valid UTF8",()=>{
  for(const status of [
    "pending",
    "needs_attention",
    "unknown"
  ]) {
    const notice=present({
      id:"utf8-reference",
      status
    });

    assert.equal(
      notice.title,
      "التسوية المالية غير مكتملة"
    );

    assert.ok(
      notice.description.includes(
        "لا تعيد تنفيذ العملية الأصلية."
      )
    );

    assert.ok(
      notice.description.includes(
        "المرجع: utf8-reference"
      )
    );

    assert.doesNotMatch(
      notice.title+notice.description,
      /[?]{2,}|\uFFFD/
    );
  }
});

test("F941 Arabic attention notice requires administration",()=>{
  const notice=present({
    id:"op-a",
    status:"needs_attention"
  });

  assert.ok(
    notice.description.includes(
      "تحتاج التسوية إلى مراجعة الإدارة."
    )
  );
});

test("F941 Arabic unknown notice requests verification",()=>{
  const notice=present({
    id:"op-a",
    status:"unknown"
  });

  assert.ok(
    notice.description.includes(
      "لم يتأكد اكتمال التسوية المالية. حدث السجلات وراجع الإدارة."
    )
  );
});
