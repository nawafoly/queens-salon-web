import test from 'node:test';
import assert from 'node:assert/strict';
import {assistantAIQuery} from '../src/helpers/assistantAIIntent.ts';
const base={intents:['price','duration'],service:'صبغة شعر',date:'',time:'',staff:'',budget:''};
test('compound informational query',()=>assert.equal(assistantAIQuery(base),'سعر مدة صبغة شعر'));
test('booking alone cannot change selection',()=>assert.equal(assistantAIQuery({...base,intents:['booking'],date:'بكرة',time:'3 العصر'}),undefined));
test('unclear and malformed output ignored',()=>{assert.equal(assistantAIQuery({...base,intents:['unclear','price']}),undefined);assert.equal(assistantAIQuery({...base,service:42}),undefined);});
test('informational hint excludes proposed time',()=>assert.equal(assistantAIQuery({...base,intents:['booking','price'],date:'الخميس',time:'3 العصر'}),'سعر صبغة شعر'));
