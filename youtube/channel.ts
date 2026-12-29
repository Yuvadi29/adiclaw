import { settings } from "../config/settings";
import { getYouTubeClient } from "./client";

/** The configured channel. Throws with how to set one if there is none. */
export function youtubeChannel(): { channelId: string; name: string } {
  const { youtube } = settings();
  if (!youtube) throw new Error("No YouTube channel is set. Add one with: adiclaw setup");
  return youtube;
}

export interface YouTubeChannelSummary {
  id: string;
  title: string;
  description: string;

  subscribers: number;
  views: number;
  videos: number;

  thumbnail: string;
}

export async function getMyChannel(): Promise<YouTubeChannelSummary> {
  const { channelId } = youtubeChannel();
  const youtube = await getYouTubeClient();

  const response = await youtube.channels.list({
    part: ["snippet", "statistics"],
    id: [channelId],
  });

  const channel = response.data.items?.[0];

  if (!channel) {
    throw new Error(
      [
        "The YouTube channel could not be found.",
        `Channel ID: ${channelId}`,
        "",
        "Check that the configured channel ID is correct.",
      ].join("\n"),
    );
  }

  return {
    id: channelId,
    title: channel.snippet?.title ?? "",
    description: channel.snippet?.description ?? "",
    subscribers: Number(channel.statistics?.subscriberCount ?? 0),
    views: Number(channel.statistics?.viewCount ?? 0),
    videos: Number(channel.statistics?.videoCount ?? 0),
    thumbnail: channel.snippet?.thumbnails?.high?.url ?? "",
  }
}
