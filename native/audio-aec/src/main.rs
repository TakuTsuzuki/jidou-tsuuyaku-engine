use std::io::{self, ErrorKind, Read, Write};
use webrtc_audio_processing::Processor;
use webrtc_audio_processing_config::{
    Config, EchoCanceller, NoiseSuppression, NoiseSuppressionLevel,
};

const INPUT_MAGIC: &[u8; 4] = b"JAE1";
const OUTPUT_MAGIC: &[u8; 4] = b"JAO1";
const PROTOCOL_MARKER: &str = "jido.audio-aec.protocol.v1";
const SOURCE_SHA256: &str = env!("JIDO_AEC_SOURCE_SHA256");
const SAMPLE_RATE: u32 = 16_000;
const FRAME_10MS_SAMPLES: usize = 160;
const FRAME_50MS_SAMPLES: usize = 800;
const FRAME_50MS_BYTES: usize = FRAME_50MS_SAMPLES * 2;
const HEADER_BYTES: usize = 16;

fn create_processor() -> io::Result<Processor> {
    let processor = Processor::new(SAMPLE_RATE)
        .map_err(|error| io::Error::other(error.to_string()))?;
    processor.set_config(Config {
        echo_canceller: Some(EchoCanceller::Full {
            stream_delay_ms: None,
        }),
        noise_suppression: Some(NoiseSuppression {
            level: NoiseSuppressionLevel::VeryHigh,
            analyze_linear_aec_output: false,
        }),
        ..Default::default()
    });
    Ok(processor)
}

fn decode_pcm(bytes: &[u8]) -> Vec<i16> {
    bytes
        .chunks_exact(2)
        .map(|pair| i16::from_le_bytes([pair[0], pair[1]]))
        .collect()
}

fn encode_sample(sample: f32) -> [u8; 2] {
    let value = (sample.clamp(-1.0, 1.0) * 32_767.0).round() as i16;
    value.to_le_bytes()
}

fn process_pair(
    processor: &Processor,
    render_pcm: &[i16],
    capture_pcm: &[i16],
) -> io::Result<Vec<u8>> {
    let mut output = Vec::with_capacity(FRAME_50MS_BYTES);
    for start in (0..FRAME_50MS_SAMPLES).step_by(FRAME_10MS_SAMPLES) {
        let mut render = vec![vec![0.0_f32; FRAME_10MS_SAMPLES]];
        let mut capture = vec![vec![0.0_f32; FRAME_10MS_SAMPLES]];
        for index in 0..FRAME_10MS_SAMPLES {
            render[0][index] = render_pcm[start + index] as f32 / 32_768.0;
            capture[0][index] = capture_pcm[start + index] as f32 / 32_768.0;
        }
        processor
            .process_render_frame(&mut render)
            .map_err(|error| io::Error::other(error.to_string()))?;
        processor
            .process_capture_frame(&mut capture)
            .map_err(|error| io::Error::other(error.to_string()))?;
        for sample in &capture[0] {
            output.extend_from_slice(&encode_sample(*sample));
        }
    }
    Ok(output)
}

fn read_header_or_eof(input: &mut impl Read) -> io::Result<Option<[u8; HEADER_BYTES]>> {
    let mut header = [0_u8; HEADER_BYTES];
    let mut offset = 0;
    while offset < header.len() {
        match input.read(&mut header[offset..]) {
            Ok(0) if offset == 0 => return Ok(None),
            Ok(0) => {
                return Err(io::Error::new(
                    ErrorKind::UnexpectedEof,
                    "truncated audio-aec header",
                ))
            }
            Ok(count) => offset += count,
            Err(error) if error.kind() == ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        }
    }
    Ok(Some(header))
}

fn run_stream() -> io::Result<()> {
    let mut processor = create_processor()?;
    let mut protocol_generation: Option<u32> = None;
    let mut input = io::stdin().lock();
    let mut output = io::stdout().lock();
    let mut payload = vec![0_u8; FRAME_50MS_BYTES * 2];
    eprintln!(
        "{{\"ok\":true,\"protocol\":\"{}\",\"sourceSha256\":\"{}\",\"sampleRate\":{},\"frameSamples\":{}}}",
        PROTOCOL_MARKER, SOURCE_SHA256, SAMPLE_RATE, FRAME_50MS_SAMPLES
    );

    while let Some(header) = read_header_or_eof(&mut input)? {
        if &header[0..4] != INPUT_MAGIC {
            return Err(io::Error::new(ErrorKind::InvalidData, "invalid audio-aec magic"));
        }
        let next_generation = u32::from_le_bytes(header[4..8].try_into().unwrap());
        if protocol_generation != Some(next_generation) {
            processor = create_processor()?;
            protocol_generation = Some(next_generation);
        }
        input.read_exact(&mut payload)?;
        let render = decode_pcm(&payload[..FRAME_50MS_BYTES]);
        let capture = decode_pcm(&payload[FRAME_50MS_BYTES..]);
        let processed = process_pair(&processor, &render, &capture)?;
        output.write_all(OUTPUT_MAGIC)?;
        output.write_all(&header[4..])?;
        output.write_all(&processed)?;
        output.flush()?;
    }
    Ok(())
}

fn self_test() -> io::Result<()> {
    let processor = create_processor()?;
    let silence = vec![0_i16; FRAME_50MS_SAMPLES];
    let output = process_pair(&processor, &silence, &silence)?;
    if output.len() != FRAME_50MS_BYTES || output.iter().any(|byte| *byte != 0) {
        return Err(io::Error::other("audio-aec self-test mismatch"));
    }
    eprintln!(
        "{{\"ok\":true,\"selfTest\":true,\"protocol\":\"{}\",\"sourceSha256\":\"{}\"}}",
        PROTOCOL_MARKER, SOURCE_SHA256
    );
    Ok(())
}

fn main() {
    let result = if std::env::args().any(|arg| arg == "--self-test") {
        self_test()
    } else {
        run_stream()
    };
    if let Err(error) = result {
        eprintln!("{{\"ok\":false,\"errorClass\":\"audio_aec_failed\",\"message\":{:?}}}", error.to_string());
        std::process::exit(1);
    }
}
