package app.phonalyze;

import java.io.*;
import org.json.JSONObject;
import android.content.Context;

// AudioRecord produces exactly the frames used for live pitch feedback.
// Keep the reference out of the recording. No playback mix is written here.
final class Takes implements Closeable {
    final File dir,pcm;
    final String song;
    final int start;
    final BufferedOutputStream output;
    int bytes;
    Takes(Context ctx,String song,int start)throws IOException{
        dir=Engine.dir(ctx,Engine.id());dir.mkdir();
        this.song=song;this.start=start;
        pcm=new File(dir,"data.pcm");
        output=new BufferedOutputStream(new FileOutputStream(pcm));
    }
    void append(byte[] data,int n)throws IOException{output.write(data,0,n);bytes+=n;}
    public void close()throws IOException{output.close();}
    JSONObject finish()throws Exception{
        try{
            if(bytes<16000)throw new IOException("录音短于半秒");
            String error=Engine.analyze(dir.getPath(),16000,1,0);
            if(!error.isEmpty())throw new IOException(error);
            pcm.delete();
            return Engine.save(dir,"跟唱录音",song,start,0);
        }catch(Exception e){Engine.remove(dir);throw e;}
    }
}
