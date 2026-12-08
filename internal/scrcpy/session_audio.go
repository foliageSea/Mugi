package scrcpy

import (
	"errors"
	"fmt"
	"log"
	"strings"
)

const (
	audioOpus = "opus"
	audioAAC  = "aac"

	// scrcpy reserves these codec IDs for a disabled stream and a fatal
	// configuration error. The latter does not identify the cause by itself.
	streamDisabled    = 0
	streamConfigError = 1
)

// ErrAudioEncoder identifies a confirmed scrcpy audio encoder startup failure.
var ErrAudioEncoder = errors.New("scrcpy audio encoder initialization failed")

// SessionFallbackError preserves the final attempt as the error cause and
// makes the previous attempts available as diagnostics (not error causes).
type SessionFallbackError struct {
	final error
	prior []string
}

func (e *SessionFallbackError) Error() string { return e.final.Error() }
func (e *SessionFallbackError) Unwrap() error { return e.final }
func (e *SessionFallbackError) Details() string {
	return "Final attempt: " + e.final.Error() + "\n\n" + strings.Join(e.prior, "\n\n")
}

func startWithAudioFallback(serial string, opts SessionOptions, start func(SessionOptions, string) (*Session, error)) (*Session, error) {
	if !opts.Audio {
		return start(opts, "")
	}
	sess, err := start(opts, audioOpus)
	if err == nil || !errors.Is(err, ErrAudioEncoder) {
		return sess, err
	}
	prior := []string{"Opus attempt: " + err.Error()}
	warning := "设备无法启动 Opus 音频编码，且当前客户端不支持 AAC，已关闭本窗口音频"
	if opts.DisableAACFallback {
		log.Printf("[session] %s: Opus encoder initialization failed; retrying without audio (AAC disabled): %v", serial, err)
	} else {
		log.Printf("[session] %s: Opus encoder initialization failed; retrying with AAC: %v", serial, err)
		sess, err = start(opts, audioAAC)
		if err == nil {
			if sess.Opts.Audio {
				sess.Warning = "设备无法启动 Opus 音频编码，已改用 AAC 音频"
			} else {
				sess.Warning = "设备无法启动 Opus 音频编码，改用 AAC 后仍无法转发音频，已关闭本窗口音频"
			}
			return sess, nil
		}
		if !errors.Is(err, ErrAudioEncoder) {
			return nil, &SessionFallbackError{final: err, prior: prior}
		}
		prior = append(prior, "AAC attempt: "+err.Error())
		log.Printf("[session] %s: AAC encoder initialization failed; retrying without audio: %v", serial, err)
		warning = "设备无法启动 Opus 或 AAC 音频编码，已关闭本窗口音频"
	}

	opts.Audio = false
	sess, err = start(opts, "")
	if err != nil {
		return nil, &SessionFallbackError{final: err, prior: prior}
	}
	sess.Warning = warning
	return sess, nil
}

// audioEncoderInitFailed examines server output, never socket errors. scrcpy
// 4.1 reports default encoder creation failure explicitly. MediaCodec init
// exceptions may instead be printed with a Java stack: require an audio
// encoder frame next to a MediaCodec creation, configuration or start frame
// in that same exception. Audio capture, runtime and video errors are distinct.
func audioEncoderInitFailed(logs, codec string) bool {
	if codec != audioOpus && codec != audioAAC {
		return false
	}
	var mediaCodecInit bool
	for _, line := range strings.Split(logs, "\n") {
		line = strings.TrimSpace(line)
		if line == "[server] ERROR: Could not create default audio encoder for "+codec {
			return true
		}
		if strings.HasPrefix(line, "[server] ERROR:") {
			mediaCodecInit = false
		}
		if strings.HasPrefix(line, "at android.media.MediaCodec.") {
			method, _, _ := strings.Cut(strings.TrimPrefix(line, "at android.media.MediaCodec."), "(")
			switch method {
			case "configure", "start", "createEncoderByType", "createByCodecName":
				mediaCodecInit = true
			}
		}
		if mediaCodecInit && (strings.HasPrefix(line, "at com.genymobile.scrcpy.audio.AudioEncoder.createMediaCodec(") ||
			strings.HasPrefix(line, "at com.genymobile.scrcpy.audio.AudioEncoder.encode(")) {
			return true
		}
	}
	return false
}

func sessionStartupError(err error, logs, audioCodec string) error {
	err = fmt.Errorf("%w\nserver logs:\n%s", err, logs)
	if audioEncoderInitFailed(logs, audioCodec) {
		return fmt.Errorf("%w: %w", ErrAudioEncoder, err)
	}
	return err
}
