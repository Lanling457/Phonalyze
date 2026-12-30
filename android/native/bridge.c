#include <jni.h>
extern char *analyze_file(const char *,int,int,int);
extern void free_result(char *);
extern int percent(void);
extern void halt(int);
JNIEXPORT jstring JNICALL Java_app_phonalyze_Engine_analyze(JNIEnv *env,jclass cls,jstring dir,jint rate,jint channels,jint mode) {
    const char *path=(*env)->GetStringUTFChars(env,dir,NULL);
    if (!path) return NULL;
    char *result=analyze_file(path,rate,channels,mode);
    (*env)->ReleaseStringUTFChars(env,dir,path);
    jstring message=(*env)->NewStringUTF(env,result);
    free_result(result);
    return message;
}
JNIEXPORT jint JNICALL Java_app_phonalyze_Engine_progress(JNIEnv *env,jclass cls){return percent();}
JNIEXPORT void JNICALL Java_app_phonalyze_Engine_cancel(JNIEnv *env,jclass cls,jboolean flag){halt(flag);}
