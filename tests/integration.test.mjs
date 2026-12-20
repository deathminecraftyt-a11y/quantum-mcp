import test from 'node:test'; import assert from 'node:assert/strict';
import * as protocol from '../packages/protocol/src/index.js';
import * as adapterPkg from '../packages/search-adapter/src/index.js';
test('exports protocole et adaptateur présents',()=>{assert.ok(Object.keys(protocol).length>0); assert.ok(Object.keys(adapterPkg).length>0);});
