/** proofread-util.mjs — 校对桥接的小工具（stage59），独立文件便于自测覆盖。 */

let seq = 0;

/** 生成原生 KProofreadNetwork 兼容的 error_id（服务端原值来自官方云，这里用确定性递增随机串）。 */
export function makeProofreadErrorId() {
  seq += 1;
  return `dsh-e-${Date.now().toString(36)}-${seq.toString(36)}`;
}
