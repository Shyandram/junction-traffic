"""Register AMIT A05 pavement markings to the NLSC orthophoto using fixed imagery."""

import argparse
import csv
from hashlib import sha256
import json
import math
from pathlib import Path

import cv2
import numpy as np


FIXTURES = Path(__file__).resolve().parent / "fixtures"
CONFIG = FIXTURES / "engine-field-validation" / "a05-registration.json"
ORIGIN = (121.312167, 25.006206)
AMIT_GSD = 0.08


def read_image(path, digest):
    content = path.read_bytes()
    if sha256(content).hexdigest() != digest:
        raise ValueError(f"Source checksum differs for {path}")
    image = cv2.imdecode(np.frombuffer(content, np.uint8), cv2.IMREAD_GRAYSCALE)
    if image is None:
        raise ValueError(f"Cannot decode {path}")
    return image


def features(sift, image, mask=None):
    points, descriptors = sift.detectAndCompute(image, mask)
    if descriptors is None:
        raise ValueError("No image features")
    return np.float32([point.pt for point in points]), descriptors


def match(sift, image, reference, prior, excluded):
    height, width = reference.shape
    mask = np.full(reference.shape, 255, np.uint8)
    for x0, y0, x1, y1 in excluded:
        mask[y0:y1, x0:x1] = 0
    targets, target_descriptors = features(sift, reference, mask)
    warped = cv2.warpAffine(image, prior, (width, height))
    candidates, candidate_descriptors = features(sift, warped)
    xdist = candidates[:, None, 0] - targets[None, :, 0]
    ydist = candidates[:, None, 1] - targets[None, :, 1]
    nearby = (xdist * xdist + ydist * ydist < 32**2).astype(np.uint8)
    pairs = cv2.BFMatcher(cv2.NORM_L2).knnMatch(candidate_descriptors, target_descriptors, k=2, mask=nearby)
    unique = {}
    for pair in pairs:
        if len(pair) == 2 and pair[0].distance < 0.75 * pair[1].distance:
            best = pair[0]
            current = unique.get(best.trainIdx)
            if current is None or best.distance < current.distance:
                unique[best.trainIdx] = best
    if len(unique) < 12:
        raise ValueError("Too few unique feature matches")
    source_xy = np.float32([candidates[row.queryIdx] for row in unique.values()])
    target_xy = np.float32([targets[row.trainIdx] for row in unique.values()])
    cv2.setRNGSeed(42)
    adjust, flags = cv2.estimateAffinePartial2D(source_xy, target_xy, ransacReprojThreshold=2.5, maxIters=20000)
    if adjust is None or flags.sum() < 12:
        raise ValueError("Too few registration inliers")
    inliers = flags.ravel().astype(bool)
    if min(np.ptp(target_xy[inliers], axis=0)) < 100:
        raise ValueError("Registration inliers lack spatial coverage")
    full = adjust @ np.vstack([prior, [0, 0, 1]])
    errors = source_xy[inliers] @ adjust[:, :2].T + adjust[:, 2] - target_xy[inliers]
    return full, target_xy[inliers], errors


def east_north(lonlat):
    # WGS84 tangent scale at the 150 m site. Geocentric curvature is negligible at this range.
    sin_lat = math.sin(math.radians(ORIGIN[1]))
    a, e2 = 6378137, 6.6943799901413165e-3
    scale = math.sqrt(1 - e2 * sin_lat**2)
    radii = np.array([a / scale * math.cos(math.radians(ORIGIN[1])), a * (1 - e2) / scale**3])
    return np.radians(lonlat - ORIGIN) * radii


def read_markings(path):
    points = {}
    group = None
    with path.open(encoding="utf-8-sig", newline="") as stream:
        for row in csv.reader(stream):
            if row[0] in ("stopline", "exitline"):
                group = row[0]
            elif len(row) == 5 and row[0] in ("A", "B", "C", "D"):
                points[f"{group}:{row[0]}"] = np.array(row[1:], dtype=float).reshape(2, 2) / AMIT_GSD
    if len(points) != 8:
        raise ValueError(f"Incomplete AMIT stop and exit line data in {path}")
    return points


def measure(directory, config, reference, ortho_lonlat):
    sift = cv2.SIFT_create(nfeatures=20000, contrastThreshold=0.012)
    crossing = json.loads((FIXTURES / "amit-a05-crosswalk-c.json").read_text())["painted_endpoint_pixels"]
    prior = np.array(config["alignment_prior_px"])
    measurements = {}
    for clip, digest in config["amit_background_sha256"].items():
        image = read_image(directory / f"{clip}_background.jpg", digest)
        affine, inliers, errors = match(sift, image, reference, prior, config["reference_exclusions_px"])

        def reference_pixels(points):
            return np.asarray(points) @ affine[:, :2].T + affine[:, 2]

        def to_enu(points):
            return east_north(ortho_lonlat(reference_pixels(points)))

        checks = []
        for point in config["check_points"].get(clip, []):
            pixels = reference_pixels(point["amit_pixel"])
            distance = np.linalg.norm(east_north(ortho_lonlat(pixels)) -
                                      east_north(ortho_lonlat(point["reference_pixel"])))
            checks.append({**point, "projected_reference_pixel": pixels.tolist(), "error_m": float(distance)})
        viewport = [inliers.min(axis=0).tolist(), inliers.max(axis=0).tolist()]
        markings = read_markings(directory / f"{clip}_linemarking.csv")
        markings["crosswalk:C"] = np.array(crossing[clip])
        # Columns map the existing Junction image-local x-right/y-up metres to east and north.
        origin = to_enu([0, 0])
        axes = (to_enu([[1 / AMIT_GSD, 0], [0, -1 / AMIT_GSD]]) - origin).T
        zeros = ortho_lonlat(np.zeros((1, 2)))
        error_m = np.linalg.norm(east_north(ortho_lonlat(errors)) - east_north(zeros), axis=1)
        measurements[clip] = {
            "affine_ref_pixels": affine.tolist(), "origin_enu_m": origin.tolist(), "axes_to_enu": axes.tolist(),
            "inliers": len(inliers), "inlier_bounds_ref_pixels": viewport,
            "inlier_p95_m": float(np.quantile(error_m, 0.95)), "checks": checks,
            "landmarks": {label: {"lon_lat": ortho_lonlat(reference_pixels(points)).tolist(),
                                  "enu_m": to_enu(points).tolist()} for label, points in markings.items()},
        }
    return measurements


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    args = parser.parse_args()
    cv2.setNumThreads(1)
    config = json.loads(CONFIG.read_text())
    source = config["reference"]
    reference = read_image(args.directory / source["path"], source["sha256"])
    if reference.shape[::-1] != tuple(source["size_px"]):
        raise ValueError("Unexpected reference dimensions")
    west, south, east, north = source["bbox_wgs84"]
    height, width = reference.shape

    def ortho_lonlat(points):
        # WMS bounds denote outer edges, while OpenCV addresses pixel centers at integers.
        return np.array([west, north]) + (np.asarray(points) + 0.5) * [(east - west) / width, (south - north) / height]

    clips = measure(args.directory, config, reference, ortho_lonlat)
    print(json.dumps({"reference": source, "enu_origin": {"lon": ORIGIN[0], "lat": ORIGIN[1], "elevation_m": 0},
                      "opencv_version": cv2.__version__, "recordings": clips}, indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
