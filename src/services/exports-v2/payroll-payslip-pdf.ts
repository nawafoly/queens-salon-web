import { DEFAULT_EXPORT_V2_BRANDING } from "./branding";
import { downloadExportV2Blob } from "./download";
import { buildExportV2FileName } from "./file-name";
import { exportV2FormatValue } from "./formatters";
import { buildPdfFromJpegPages } from "./pdf";
import type { ExportV2Report, ExportV2Value } from "./types";

const W=1131,H=1600,M=54,FOOT=1542;
const C={ink:"#172033",navy:"#101828",white:"#fff",gold:"#C49A3A",paleGold:"#FBF5E7",green:"#177A55",paleGreen:"#EDF7F2",red:"#A3324A",paleRed:"#FBEFF2",soft:"#F7F8FA",border:"#D9DEE7",muted:"#667085"};
const FONT='Tahoma, Arial, "Segoe UI", sans-serif';
function font(ctx:CanvasRenderingContext2D,size:number,weight=500){ctx.font=`${weight} ${size}px ${FONT}`;}
function rr(ctx:CanvasRenderingContext2D,x:number,y:number,w:number,h:number,r:number,fill:string,stroke?:string){ctx.beginPath();ctx.roundRect(x,y,w,h,r);ctx.fillStyle=fill;ctx.fill();if(stroke){ctx.strokeStyle=stroke;ctx.lineWidth=1;ctx.stroke();}}
function text(ctx:CanvasRenderingContext2D,value:unknown,x:number,y:number,max:number,opt:{size?:number;weight?:number;color?:string;align?:CanvasTextAlign;dir?:CanvasDirection}={}){ctx.save();ctx.direction=opt.dir||"rtl";ctx.textAlign=opt.align||"right";ctx.textBaseline="top";ctx.fillStyle=opt.color||C.ink;font(ctx,opt.size||16,opt.weight||500);let t=String(value??"—").replace(/\b\d{4}-\d{2}(?:-\d{2})?\b/g,"\u2066$&\u2069");while(ctx.measureText(t).width>max&&t.length>2)t=t.slice(0,-2)+"…";ctx.fillText(t,x,y,max);ctx.restore();}
function summary(report:ExportV2Report<Record<string,ExportV2Value>>,token:string){return report.summary.find(i=>i.label.includes(token));}
function load(src?:string){if(!src)return Promise.resolve<HTMLImageElement|null>(null);return new Promise<HTMLImageElement|null>(resolve=>{const i=new Image();i.crossOrigin="anonymous";const timer=setTimeout(()=>resolve(null),4000);i.onload=()=>{clearTimeout(timer);resolve(i)};i.onerror=()=>{clearTimeout(timer);resolve(null)};i.src=src;});}
async function jpeg(canvas:HTMLCanvasElement){const b=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(v=>v?resolve(v):reject(new Error("تعذر إنشاء PDF كشف الراتب.")),"image/jpeg",0.95));return new Uint8Array(await b.arrayBuffer());}

export async function buildPayrollPayslipExecutivePdfBytes<Row extends Record<string,ExportV2Value>>(input:ExportV2Report<Row>){
  if(typeof document==="undefined") throw new Error("تصدير PDF يتطلب المتصفح.");
  if(document.fonts?.ready) await document.fonts.ready;
  const report=input as unknown as ExportV2Report<Record<string,ExportV2Value>>;
  const canvas=document.createElement("canvas");canvas.width=W;canvas.height=H;const ctx=canvas.getContext("2d",{alpha:false});if(!ctx)throw new Error("تعذر إنشاء كشف الراتب.");ctx.fillStyle=C.white;ctx.fillRect(0,0,W,H);
  const branding={...DEFAULT_EXPORT_V2_BRANDING,...report.branding};const logo=await load(branding.logoUrl);
  rr(ctx,M,34,W-M*2,150,22,C.navy,C.navy);ctx.fillStyle=C.gold;rr(ctx,M+2,36,W-M*2-4,7,3,C.gold);
  const right=W-M-24;if(logo){const ratio=Math.min(150/logo.width,62/logo.height);const w=logo.width*ratio,h=logo.height*ratio;rr(ctx,right-180,72,180,72,14,C.navy);ctx.drawImage(logo,right-90-w/2,108-h/2,w,h);}else{text(ctx,"مَلِكات",right,84,170,{size:28,weight:900,color:C.gold});}
  text(ctx,report.title || "كشف راتب موظفة",right-210,66,600,{size:34,weight:900,color:C.white});text(ctx,report.subtitle||"—",right-210,111,600,{size:17,weight:700,color:"#D5D9E2"});
  rr(ctx,M+20,76,205,64,13,"#161C29",C.gold);text(ctx,"رمز التقرير",M+205,87,160,{size:11,weight:700,color:"#B8BFCC"});text(ctx,report.reportCode||"HR-PAYSLIP",M+205,108,160,{size:17,weight:900,color:C.gold});

  const meta = [{label:"الفترة",value:report.period}, ...(report.filters || [])];
  const metaWidth = (W - 2*M - 30) / 4;
  meta.forEach((item,i) => {
    const y = 198 + Math.floor(i / 4) * 68;
    const x = W - M - metaWidth - (i % 4)*(metaWidth+10);
    rr(ctx,x,y,metaWidth,60,10,C.white,C.border);
    text(ctx,item.label,x+metaWidth-12,y+8,metaWidth-24,{size:13,weight:700,color:C.muted});
    text(ctx,item.value,x+metaWidth-12,y+31,metaWidth-24,{size:15,weight:900});
  });
  const cy = 202 + Math.ceil(meta.length / 4) * 68;
  const cards = ["الراتب الأساسي","الإضافات والمكافآت","تعويض رصيد الإجازات","إجمالي الخصومات","الصافي"]
    .map(key => summary(report,key)).filter(item => item !== undefined);
  const cw = (W - M*2 - (cards.length-1)*10) / cards.length;
  cards.forEach((item,i) => {
    const x = W - M - cw - i*(cw+10);
    const net = item.label.includes("الصافي");
    const deduction = item.label.includes("خصومات");
    rr(ctx,x,cy,cw,74,12,net ? C.navy : deduction ? C.paleRed : C.soft,C.border);
    text(ctx,deduction ? "خصومات الفترة" : item.label,x+cw-10,cy+11,cw-20,{size:12,weight:700,color:net ? C.white : C.ink});
    text(ctx,exportV2FormatValue(item.value,item.type),x+cw-10,cy+39,cw-20,
      {size:17,weight:900,color:net ? C.white : deduction ? C.red : C.ink});
  });

  const columns = [330,180,W-M*2-510];
  const pages: {bytes:Uint8Array; width:number; height:number}[] = [];
  const finishPage = async () => {
    ctx.strokeStyle=C.border;
    ctx.beginPath();
    ctx.moveTo(M,FOOT-15);
    ctx.lineTo(W-M,FOOT-15);
    ctx.stroke();
    text(ctx,"مَلِكات • كشف راتب سري للاستخدام الإداري والموظفة",W-M,FOOT,660,{size:12,color:C.muted});
    text(ctx,"صفحة " + (pages.length+1),M+120,FOOT,120,{size:12,color:C.muted});
    pages.push({bytes:await jpeg(canvas),width:W,height:H});
  };
  const tableHeader = (y:number) => {
    let x = W-M;
    ["البند","القيمة","ملاحظة"].forEach((h,i) => {
      const w = columns[i];
      x-=w;
      ctx.fillStyle=C.navy;
      ctx.fillRect(x,y,w,36);
      text(ctx,h,x+w/2,y+10,w-14,{size:14,weight:900,color:C.white,align:"center"});
    });
    return y+36;
  };
  const wrap = (value:string) => {
    font(ctx,13,500);
    const lines:string[] = [];
    let line = "";
    for (const word of value.split(/\s+/)) {
      if (line && ctx.measureText(line + " " + word).width > columns[2]-28) {
        lines.push(line);
        line = "";
      }
      line = line ? line+" "+word : word;
    }
    lines.push(line);
    return lines;
  };
  let y = tableHeader(cy+91);
  for (const [index,row] of report.rows.entries()) {
    const label = String(row.item || "");
    const value = typeof row.value === "number" ? exportV2FormatValue(row.value,"currency") : String(row.value ?? "—");
    const note = wrap(String(row.note || "—"));
    const height = Math.max(40,18*note.length+12);
    if (y+height > FOOT-30) {
      await finishPage();
      ctx.fillStyle = C.white;
      ctx.fillRect(0,0,W,H);
      text(ctx,report.title || report.subtitle,W-M,40,W-M*2,{size:20,weight:900});
      text(ctx,report.period,W-M,73,W-M*2,{size:15,color:C.muted});
      y=tableHeader(110);
    }
    const total = label.startsWith("إجمالي") || label.includes("الصافي") || label.startsWith("مبلغ الصرف");
    const color = label.includes("خصم") || label.includes("الخصومات") || Number(row.value)<0 ? C.red :
      label.includes("الصافي") || label.startsWith("مبلغ الصرف") ? C.green : C.ink;
    let x=W-M;
    columns.forEach((w,i) => {
      x-=w;
      ctx.fillStyle=total ? "#EEF3F8" : index%2 ? C.soft : C.white;
      ctx.fillRect(x,y,w,height);
      ctx.strokeStyle=C.border;
      ctx.strokeRect(x,y,w,height);
      if (i===2) note.forEach((line,j) => text(ctx,line,x+w-12,y+(height-note.length*18)/2+1+j*18,w-24,{size:13}));
      else text(ctx,i===0 ? label : value,i===0 ? x+w-12 : x+w/2,y+height/2-8,w-24,
        {size:14,weight:total?900:700,color:i===1?color:C.ink,align:i===0?"right":"center"});
    });
    y+=height;
  }
  if (FOOT-y>76) {
    rr(ctx,M,y+12,W-2*M,44,10,C.paleGold);
    text(ctx,"الخصومات المؤجلة لا تدخل في إجمالي خصومات الفترة. الاعتماد لا يثبت تسليم المبلغ، والتسويات المعلّقة مستقلة عن الصرف.",
      W-M-14,y+25,W-M*2-28,{size:13,weight:700});
  }
  await finishPage();
  return buildPdfFromJpegPages(pages,595.28,841.89);
}

export async function exportPayrollPayslipExecutivePdf<Row extends Record<string,ExportV2Value>>(report:ExportV2Report<Row>){const bytes=await buildPayrollPayslipExecutivePdfBytes(report);downloadExportV2Blob(new Blob([bytes],{type:"application/pdf"}),buildExportV2FileName(report,"pdf"));}
