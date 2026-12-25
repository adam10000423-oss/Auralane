use super::*;

pub fn png_bytes(payload: &Value) -> Result<Vec<u8>, String> {
    let values = payload["bytes"].as_array().ok_or("PNG bytes missing")?;
    if values.len() > 1024 * 1024 { return Err("PNG exceeds 1 MB".into()); }
    let bytes: Vec<u8> = values.iter().map(|value| value.as_u64().and_then(|n| u8::try_from(n).ok()).ok_or("Invalid PNG byte".to_owned())).collect::<Result<_, _>>()?;
    if !bytes.starts_with(b"\x89PNG\r\n\x1a\n") { return Err("Expected a PNG image".into()); }
    Ok(bytes)
}

pub fn decode(bytes: &[u8]) -> Result<arboard::ImageData<'static>, String> {
    let mut decoder = png::Decoder::new(std::io::Cursor::new(bytes));
    decoder.set_transformations(png::Transformations::normalize_to_color8());
    let mut reader = decoder.read_info().map_err(|e| e.to_string())?;
    let width = reader.info().width as usize;
    let height = reader.info().height as usize;
    if width == 0 || height == 0 || width > 4096 || height > 4096 || width * height > 4_000_000 { return Err("PNG dimensions exceed limit".into()); }
    let mut pixels = vec![0; reader.output_buffer_size().ok_or("Invalid PNG size")?];
    let info = reader.next_frame(&mut pixels).map_err(|e| e.to_string())?;
    pixels.truncate(info.buffer_size());
    let rgba = match info.color_type {
        png::ColorType::Rgba => pixels,
        png::ColorType::Rgb => pixels.chunks_exact(3).flat_map(|p| [p[0], p[1], p[2], 255]).collect(),
        png::ColorType::Grayscale => pixels.into_iter().flat_map(|p| [p, p, p, 255]).collect(),
        png::ColorType::GrayscaleAlpha => pixels.chunks_exact(2).flat_map(|p| [p[0], p[0], p[0], p[1]]).collect(),
        _ => return Err("Unsupported PNG format".into())
    };
    Ok(arboard::ImageData { width, height, bytes: std::borrow::Cow::Owned(rgba) })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn validates_and_decodes_export_without_remote_resources() {
        assert!(png_bytes(&json!({"bytes":[1,2,3]})).is_err());
        let mut bytes = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut bytes, 1, 1);
            encoder.set_color(png::ColorType::Rgba);
            encoder.set_depth(png::BitDepth::Eight);
            encoder.write_header().unwrap().write_image_data(&[255, 0, 0, 255]).unwrap();
        }
        let image = decode(&png_bytes(&json!({"bytes":bytes})).unwrap()).unwrap();
        assert_eq!(image.bytes.as_ref(), &[255, 0, 0, 255]);
        assert!(decode(b"not an image").is_err());
    }
}
