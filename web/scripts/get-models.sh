#!/bin/sh
# MediaPipe face model (Apache 2.0), served with the site.
set -e
mkdir -p public/models
curl -fsSL -o public/models/blaze_face_short_range.tflite \
  https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/latest/blaze_face_short_range.tflite
