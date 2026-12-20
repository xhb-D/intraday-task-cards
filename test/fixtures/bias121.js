import { bias121 } from '../../src/bias121.js';
import { makeUnified, withBiasBoard } from '../../src/capture-unified.js';

export const chinaTime = value => Date.parse(value + '+08:00');
export const simStart = chinaTime('2026-12-15T14:35:00');
export const blank121 = () => withBiasBoard(makeUnified());

export function review121(overrides = {}) {
  const asOf=overrides.asOf ?? simStart;
  const proof=overrides.proof ?? [];
  return {
    day:'2026-12-15',asOf,event:'review',bias:'neutral',side:'none',quality:'ready',rule:'balance',proof,
    proofAt:Object.fromEntries(proof.map(key=>[key,asOf])),
    reference:{priorDay:'2026-12-14',contract:'CL 连续图 · 回放口径',low:76.8,high:77.8,poc:77.3,method:'main',
      source:'同口径昨日完整 ETH 的主峰'},
    today:'',merged:'',position:'wait',basis:'上日均衡，先比较双方的攻守。',invalidated:'',gained:'',
    next:'下次复核旧区边缘的接管情况',note:'',...overrides
  };
}

export function seed121() {
  const data=blank121();
  const board=data.sections.bias121=bias121.create();
  const at=simStart;
  bias121.append(board,'CL',review121(),at);
  bias121.append(board,'CL',review121({day:'2026-12-15',asOf:at+60000,rule:'hold',side:'long',
    invalidated:'原先尚未看到一方占优',gained:'午间收回旧 POC 后重返旧区成交',
    today:'模拟午间推进后的回测区',
    merged:'当前位置接近两日共同厚区，距离共同下沿仍远',
    basis:'模拟价格重返原区，当前位置接近共同厚区。',next:'再测午间回测区，看卖方能否取得并守住低位',position:'wait'}),at+60000);
  bias121.append(board,'ES',review121({day:'2026-12-18',asOf:chinaTime('2026-12-18T10:40:00'),
    reference:{priorDay:'2026-12-17',contract:'ES 连续图 · 回放口径',low:7200,high:7270,poc:7258.75,method:'main',source:'示例边界；仅用于操作演示'},
    basis:'先按区域试用中性判断。',next:'下次对照低位是否再次扩展'}),chinaTime('2026-12-18T10:40:00'));
  return data;
}
