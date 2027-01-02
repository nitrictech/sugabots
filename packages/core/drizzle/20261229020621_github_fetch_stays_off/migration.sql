-- fetch_repository is new, and a tool that only reads is allowed until someone chooses otherwise.
-- A GitHub connector whose 22 older tools are all off stays off. delete_comment is off by default.
UPDATE "connector" SET "tool_access" = "tool_access" || '{"fetch_repository": "off"}'
WHERE "kind" = 'github' AND (
	SELECT count(*) = 22 AND bool_and("value" = 'off')
	FROM jsonb_each_text('{"delete_comment": "off"}' || "tool_access")
);
