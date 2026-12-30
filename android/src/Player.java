package app.phonalyze;
import android.app.*;
import android.content.*;
import android.os.*;
import android.media.*;
import android.media.session.*;
import android.view.KeyEvent;
import java.io.File;

public class Player extends Service {
    final class Link extends Binder { Player instance(){return Player.this;} }
    private MediaPlayer audio;
    private MediaSession session;
    private AudioFocusRequest focus;
    private String title="",key="";
    private boolean foreground;
    private float speed=1,pitch=1;
    private int a=-1,b=-1;
    private final Handler timer=new Handler(Looper.getMainLooper());
    private final Runnable loop=new Runnable(){
        public void run(){
            if(audio!=null&&audio.isPlaying()&&a>=0&&b>a){
                if(audio.getCurrentPosition()>=b)seek(a);
                timer.postDelayed(this,35);
            }
        }
    };
    @Override public IBinder onBind(Intent i){return new Link();}
    @Override public void onCreate(){
        super.onCreate();
        getSystemService(NotificationManager.class).createNotificationChannel(new NotificationChannel("audio","歌曲播放",NotificationManager.IMPORTANCE_LOW));
        session=new MediaSession(this,"Phonalyze");
        session.setCallback(new MediaSession.Callback(){
            public void onPlay(){play();}
            public void onPause(){pause();}
            public void onSeekTo(long t){seek((int)t);}
            public void onStop(){pause();}
        });
        focus=new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN).setOnAudioFocusChangeListener(state->{if(state<0)pause();}).build();
    }
    public int onStartCommand(Intent i,int flags,int id){
        if(i!=null && "toggle".equals(i.getAction())){if(playing())pause();else play();}
        else if(playing())notifyState();
        else stopSelf(id);
        return START_NOT_STICKY;
    }
    boolean playing(){return audio!=null&&audio.isPlaying();}
    int pos(){return audio==null?0:audio.getCurrentPosition();}
    void open(String id,String stem,String label,int ms,boolean run)throws Exception{
        if(!stem.matches("mix|voice|back"))throw new IllegalArgumentException();
        String next=id+"/"+stem;
        if(!next.equals(key)){
            MediaPlayer m=new MediaPlayer();
            try{
                m.setWakeMode(this,PowerManager.PARTIAL_WAKE_LOCK);
                m.setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).build());
                m.setDataSource(new File(Engine.dir(this,id),stem+".wav").getPath());
                m.prepare();
            }catch(Exception e){m.release();throw e;}
            if(audio!=null)audio.release();
            audio=m;key=next;title=label;
            m.setOnCompletionListener(x->{if(a>=0&&b>a){seek(a);play();}else pause();});
            session.setMetadata(new MediaMetadata.Builder().putString(MediaMetadata.METADATA_KEY_TITLE,title)
                .putLong(MediaMetadata.METADATA_KEY_DURATION,m.getDuration()).build());
        }
        if(!run&&playing())pause();
        seek(ms);if(run)play();
    }
    void seek(int ms){
        if(audio!=null)audio.seekTo(Math.max(0,ms),MediaPlayer.SEEK_CLOSEST);
    }
    void range(int x,int y){a=x;b=y;timer.removeCallbacks(loop);timer.post(loop);}
    void params(float s,float p){
        speed=Math.max(.5f,Math.min(1.5f,s));pitch=Math.max(.5f,Math.min(2f,p));
        if(playing())apply();
    }
    void apply(){
        audio.setPlaybackParams(new PlaybackParams().setSpeed(speed).setPitch(pitch).setAudioFallbackMode(PlaybackParams.AUDIO_FALLBACK_MODE_DEFAULT));
    }
    void play(){
        if(audio==null)return;
        try{
            if(getSystemService(AudioManager.class).requestAudioFocus(focus)!=AudioManager.AUDIOFOCUS_REQUEST_GRANTED)return;
            if(pos()>=audio.getDuration()-25)seek(0);
            audio.start();apply();
            if(!foreground)startForegroundService(new Intent(this,Player.class));
            session.setActive(true);notifyState();range(a,b);
        }catch(Exception e){pause();}
    }
    void pause(){
        if(playing())audio.pause();
        timer.removeCallbacks(loop);
        getSystemService(AudioManager.class).abandonAudioFocusRequest(focus);
        if(foreground){notifyState();stopForeground(STOP_FOREGROUND_DETACH);foreground=false;stopSelf();}
    }
    private void notifyState(){
        boolean run=playing();
        session.setPlaybackState(new PlaybackState.Builder().setActions(PlaybackState.ACTION_PLAY_PAUSE|PlaybackState.ACTION_PAUSE|PlaybackState.ACTION_PLAY|PlaybackState.ACTION_SEEK_TO)
            .setState(run?PlaybackState.STATE_PLAYING:PlaybackState.STATE_PAUSED,pos(),speed).build());
        PendingIntent toggle=PendingIntent.getService(this,0,new Intent(this,Player.class).setAction("toggle"),PendingIntent.FLAG_IMMUTABLE);
        PendingIntent open=PendingIntent.getActivity(this,0,new Intent(this,Main.class),PendingIntent.FLAG_IMMUTABLE);
        Notification n=new Notification.Builder(this,"audio").setContentTitle(title).setSmallIcon(android.R.drawable.ic_media_play)
            .setOngoing(run).setContentIntent(open).setOnlyAlertOnce(true)
            .addAction(run?android.R.drawable.ic_media_pause:android.R.drawable.ic_media_play,run?"暂停":"播放",toggle)
            .setStyle(new Notification.MediaStyle().setMediaSession(session.getSessionToken()).setShowActionsInCompactView(0)).build();
        startForeground(31,n);foreground=true;
    }
    @Override public void onDestroy(){
        timer.removeCallbacksAndMessages(null);session.release();if(audio!=null)audio.release();
        getSystemService(NotificationManager.class).cancel(31);super.onDestroy();
    }
}
