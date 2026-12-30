package app.phonalyze;

import java.io.*;
import java.math.BigInteger;
import java.net.*;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.util.Locale;
import javax.net.ssl.HttpsURLConnection;

/** No arbitrary network destinations or user paths pass through the WebView bridge. */
final class ModelStore {
    static final String NAME="UVR-MDX-NET-Voc_FT.onnx";
    static final long SIZE=66_762_490L;
    private static final String HASH="534b2070fcc7df514b13ef660dc8cbb328679c2374d04354a5c42bb14ecce111";
    private static final String[] URLS={
        "https://github.com/lululu0515/Phonalyze/releases/download/v1.0.0/"+NAME,
        "https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/"+NAME
    };
    interface Listener {void update(int source,long bytes);}
    private final File dir;
    private final Listener listener;
    private volatile boolean stopped;
    private volatile HttpsURLConnection active;

    ModelStore(File home,Listener listener){
        this.dir=new File(home,"models");
        this.listener=listener;
    }
    boolean installed(){return new File(dir,NAME).length()==SIZE;}
    void cancel(){
        stopped=true;
        HttpsURLConnection c=active;
        if(c!=null)new Thread(c::disconnect,"CancelModel").start();
    }
    private void check()throws IOException{
        if(stopped)throw new InterruptedIOException("下载已取消");
    }
    void download(int first)throws Exception{
        if(first<0||first>=URLS.length)throw new IOException("未知下载来源");
        for(int attempt=0;attempt<2;attempt++){
            int source=(first+attempt)%2;
            try{
                check();
                listener.update(source,0);
                fetch(source);
                return;
            }catch(IOException ex){
                check();
                if(attempt==1)throw new IOException("两个来源均失败，请检查网络或导入本地模型",ex);
            }
        }
    }
    private void fetch(int source)throws Exception{
        URL url=new URL(URLS[source]);
        for(int redirects=0;redirects<=5;redirects++){
            check();
            String host=url.getHost().toLowerCase(Locale.ROOT);
            if(!"https".equals(url.getProtocol())||url.getUserInfo()!=null||
                    !(host.equals("github.com")||host.endsWith(".githubusercontent.com")))
                throw new IOException("下载地址无效");
            HttpsURLConnection c=(HttpsURLConnection)url.openConnection();
            active=c;
            try{
                c.setInstanceFollowRedirects(false);
                c.setConnectTimeout(15000);
                c.setReadTimeout(20000);
                c.setRequestProperty("Accept-Encoding","identity");
                c.setRequestProperty("User-Agent","Phonalyze-Android");
                int status=c.getResponseCode();
                if(status==301||status==302||status==303||status==307||status==308){
                    String location=c.getHeaderField("Location");
                    if(location==null)throw new IOException("缺少下载地址");
                    url=new URL(url,location);
                    continue;
                }
                if(status!=200)throw new IOException("下载失败 HTTP "+status);
                long expected=c.getContentLengthLong();
                if(expected>=0&&expected!=SIZE)throw new IOException("模型大小不匹配");
                install(c.getInputStream(),source);
                return;
            }finally{active=null;c.disconnect();}
        }
        throw new IOException("重定向次数过多");
    }
    void install(InputStream input,int source)throws Exception{
        if(input==null)throw new IOException("无法读取文件");
        File tmp=null;
        try(InputStream in=input){
            if(!dir.isDirectory()&&!dir.mkdirs())throw new IOException("无法创建模型目录");
            tmp=File.createTempFile("voice-",".part",dir);
            MessageDigest digest=MessageDigest.getInstance("SHA-256");
            long total=0,last=0;
            byte[] chunk=new byte[65536];
            try(FileOutputStream out=new FileOutputStream(tmp)){
                for(int n;(n=in.read(chunk))!=-1;){
                    check();
                    total+=n;
                    if(total>SIZE)throw new IOException("文件过大，请使用 "+NAME);
                    digest.update(chunk,0,n);out.write(chunk,0,n);
                    if(total-last>=262144||total==SIZE){listener.update(source,total);last=total;}
                }
                out.getFD().sync();
            }
            String hash=String.format(Locale.ROOT,"%064x",new BigInteger(1,digest.digest()));
            if(total!=SIZE||!hash.equals(HASH))throw new IOException("校验未通过，请使用 "+NAME);
            check();
            Files.move(tmp.toPath(),new File(dir,NAME).toPath(),StandardCopyOption.ATOMIC_MOVE,StandardCopyOption.REPLACE_EXISTING);
        }finally{if(tmp!=null)tmp.delete();}
    }
}
