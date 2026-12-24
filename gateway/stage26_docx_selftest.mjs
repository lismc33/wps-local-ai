// stage26_docx_selftest.mjs — 验证 docx-writer 产出的包可被 python-docx / Word 打开。
import { writeDocx } from "./docx-writer.mjs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const out = join(tmpdir(), "dsh-stage26-selftest.docx");
await writeDocx(out, "# 雨\n\n雨把城市洗成一枚透明的贝壳。\n\n- 行人撑着傍晚慢慢回家\n- **粗体** 测试");
console.log("[stage26] wrote", out);
