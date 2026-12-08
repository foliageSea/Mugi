package scrcpy

import (
	"errors"
	"fmt"
	"io"
	"slices"
	"strings"
	"testing"
)

const missingOpusLog = "[server] ERROR: Could not create default audio encoder for opus\r\n" +
	"List of audio encoders:\n    --audio-codec=aac --audio-encoder=OMX.google.aac.encoder (hybrid)"

const aacConfigLog = "[server] ERROR: Exception on thread Thread[audio-encoder,5,main]\n" +
	"android.media.MediaCodec$CodecException: Error 0x80001001\n" +
	"\tat android.media.MediaCodec.native_configure(Native Method)\n" +
	"\tat android.media.MediaCodec.configure(MediaCodec.java:2179)\n" +
	"\tat com.genymobile.scrcpy.audio.AudioEncoder.encode(AudioEncoder.java:233)"

func TestAudioEncoderInitFailure(t *testing.T) {
	for _, tc := range []struct {
		name, logs, codec string
		match             bool
	}{
		{"reported missing Opus", missingOpusLog, audioOpus, true},
		{"missing AAC", "[server] ERROR: Could not create default audio encoder for aac", audioAAC, true},
		{"AAC configure stack", aacConfigLog, audioAAC, true},
		{"wrong codec", missingOpusLog, audioAAC, false},
		{"audio disabled", missingOpusLog, "", false},
		{"bare EOF", "", audioOpus, false},
		{"video encoder", strings.ReplaceAll(aacConfigLog, "audio.AudioEncoder", "video.SurfaceEncoder"), audioAAC, false},
		{"runtime error", strings.ReplaceAll(aacConfigLog, ".configure(", ".queueInputBuffer("), audioAAC, false},
		{"audio capture error", "[server] ERROR: Audio capture error\njava.io.IOException: Could not read audio: -1", audioOpus, false},
		{"unrelated stacks", "[server] ERROR: Video encoding error\n\tat android.media.MediaCodec.configure(MediaCodec.java:2179)\n[server] ERROR: Audio capture error\n\tat com.genymobile.scrcpy.audio.AudioEncoder.encode(AudioEncoder.java:233)", audioOpus, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			err := sessionStartupError(io.EOF, tc.logs, tc.codec)
			if !errors.Is(err, io.EOF) || !strings.Contains(err.Error(), tc.logs) {
				t.Fatalf("lost underlying error or logs: %v", err)
			}
			if got := errors.Is(err, ErrAudioEncoder); got != tc.match {
				t.Fatalf("audio encoder classification = %v, want %v: %v", got, tc.match, err)
			}
		})
	}
}

func TestStartWithAudioFallback(t *testing.T) {
	opusErr := sessionStartupError(io.EOF, missingOpusLog, audioOpus)
	aacErr := sessionStartupError(io.EOF, aacConfigLog, audioAAC)
	videoErr := errors.New("video socket: connection refused\nserver logs:\nlast attempt logs")
	for _, tc := range []struct {
		name           string
		noAudio, noAAC bool
		errByAttempt   []error
		wantAttempts   []string
		wantErr        error
		wantWarning    string
		wantPrior      []error
	}{
		{name: "Opus direct", wantAttempts: []string{audioOpus}},
		{name: "audio not requested", noAudio: true, noAAC: true, wantAttempts: []string{""}},
		{name: "generic EOF", errByAttempt: []error{io.EOF}, wantAttempts: []string{audioOpus}, wantErr: io.EOF},
		{name: "AAC succeeds", errByAttempt: []error{opusErr}, wantAttempts: []string{audioOpus, audioAAC}, wantWarning: "已改用 AAC"},
		{name: "AAC also fails", errByAttempt: []error{opusErr, aacErr}, wantAttempts: []string{audioOpus, audioAAC, ""}, wantWarning: "已关闭本窗口音频"},
		{name: "client does not support AAC", noAAC: true, errByAttempt: []error{opusErr}, wantAttempts: []string{audioOpus, ""}, wantWarning: "当前客户端不支持 AAC"},
		{name: "AAC unrelated failure", errByAttempt: []error{opusErr, videoErr}, wantAttempts: []string{audioOpus, audioAAC}, wantErr: videoErr, wantPrior: []error{opusErr}},
		{name: "silent attempt fails", errByAttempt: []error{opusErr, aacErr, videoErr}, wantAttempts: []string{audioOpus, audioAAC, ""}, wantErr: videoErr, wantPrior: []error{opusErr, aacErr}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			opts := SessionOptions{Audio: !tc.noAudio, DisableAACFallback: tc.noAAC, Mode: "display", Width: 720, Height: 960, StartApp: "com.example.app"}
			var calls []string
			sess, err := startWithAudioFallback("test-serial", opts, func(attempt SessionOptions, codec string) (*Session, error) {
				i := len(calls)
				calls = append(calls, codec)
				want := opts
				want.Audio = codec != ""
				if attempt != want {
					t.Fatalf("attempt %d options %+v, want %+v", i+1, attempt, want)
				}
				if i < len(tc.errByAttempt) {
					return nil, tc.errByAttempt[i]
				}
				return &Session{Opts: attempt, AudioCodec: codec}, nil
			})
			if !slices.Equal(calls, tc.wantAttempts) {
				t.Fatalf("attempts %q, want %q", calls, tc.wantAttempts)
			}
			if !errors.Is(err, tc.wantErr) {
				t.Fatalf("error = %v, want %v", err, tc.wantErr)
			}
			if err != nil {
				if sess != nil || err.Error() != tc.wantErr.Error() || errors.Is(err, ErrAudioEncoder) {
					t.Fatalf("lost final error or misclassified it: session=%v, error=%v", sess, err)
				}
				if len(tc.wantPrior) != 0 {
					var fallback *SessionFallbackError
					if !errors.As(err, &fallback) {
						t.Fatal("missing fallback diagnostics")
					}
					for _, attempt := range append([]error{tc.wantErr}, tc.wantPrior...) {
						if !strings.Contains(fallback.Details(), attempt.Error()) {
							t.Errorf("details missing %q", attempt)
						}
					}
				}
				return
			}
			if sess == nil || sess.AudioCodec != calls[len(calls)-1] || (tc.wantWarning == "" && sess.Warning != "") || !strings.Contains(sess.Warning, tc.wantWarning) {
				t.Fatalf("unexpected session %+v", sess)
			}
		})
	}
}

func TestSessionShellCommandAudio(t *testing.T) {
	for _, codec := range []string{audioOpus, audioAAC, ""} {
		command := sessionShellCommand("01234567", SessionOptions{Audio: codec != ""}, codec)
		args := strings.Fields(command)
		if codec == "" {
			if !slices.Contains(args, "audio=false") || strings.Contains(command, "audio_codec=") {
				t.Errorf("no-audio command = %q", command)
			}
		} else if !slices.Contains(args, "audio=true") || !slices.Contains(args, fmt.Sprintf("audio_codec=%s", codec)) {
			t.Errorf("%s command = %q", codec, command)
		}
	}
}
