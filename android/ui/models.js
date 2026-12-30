'use strict';
const modelSources=['Phonalyze','TRvlvr · model_repo'];
let modelJob=null,resumeImport=null;
function modelPanel(kind=null){
 if(modelJob!==null){showTransfer();return}
 resumeImport=kind;
 const installed=Phone.model();
 panel('AI 人声分离',`<article><b>${installed?'已安装':'可用模型'} · 63.67 MiB</b><h3>UVR-MDX-NET-Voc_FT.onnx</h3><small>下载后在手机上离线分离。不会上传歌曲或录音。</small></article>
 <p>两个来源提供同一模型，下载失败会自动尝试另一来源。建议连接无线网络，下载时请保持应用打开。</p>`+
 modelSources.map((source,i)=>item((installed?'重新下载 · ':'下载 · ')+source,i?'GitHub · all_public_uvr_models':'GitHub · v1.0.0',`beginDownload(${i})`)).join('')+
 item('导入本地模型','已有同名文件时可离线安装',"pick('model',0)"));
}
function beginDownload(source){
 if(mic||!$('busy').hidden)return toast('请先完成当前任务');
 send('model',{source});
}
function showTransfer(){
 panel('正在安装人声模型',`<article><strong id="downloadPct"></strong><p id="downloadFrom"></p><progress id="downloadBar" max="66762490" style="width:100%;accent-color:var(--accent)"></progress><p id="downloadSize"></p></article>
 <p>关闭面板后仍可在应用内查看进度。文件校验通过后才会替换已安装的模型。</p>
 <button style="width:100%" class="danger" onclick="Phone.cancel()">取消安装</button>`);
 modelProgress(modelJob.source,modelJob.bytes);
}
function modelStart(first){
 modelJob={first,source:first,bytes:0};
 $('busy').hidden=false;
 $('busy').innerHTML='模型安装中 <button onclick="modelPanel()">查看进度</button>';
 showTransfer();
}
function modelProgress(source,bytes){
 if(!modelJob)return;
 Object.assign(modelJob,{source,bytes});
 const pct=Math.floor(bytes*100/66762490);
 $('busy').firstChild.textContent='模型安装 '+pct+'%　';
 if(!$('downloadBar'))return;
 ui('downloadPct',pct===100?'正在校验':pct+'%');
 ui('downloadFrom',source<0?'本地文件':(source!==modelJob.first?'已切换来源 · ':'')+modelSources[source]);
 $('downloadBar').value=bytes;
 ui('downloadSize',(bytes/1048576).toFixed(2)+' / 63.67 MiB');
}
function modelDone(message){
 const open=$('sheet').open&&$('downloadBar');
 modelJob=null;
 $('busy').hidden=true;
 $('busy').innerHTML='正在读取音频 <button onclick="Phone.cancel()">取消</button>';
 if(page===3)go(3);
 if(message){
  if(open)modelPanel(resumeImport);
  toast(message);return;
 }
 if(open){
  if(resumeImport)panel('模型已就绪',item('继续导入','使用 AI 人声分离',`pick('${resumeImport}',2)`));
  else closeSheet();
 }
 resumeImport=null;toast('AI 人声模型已安装');
}
