# -----------------------------------------------------------
# Nuon-provided variables (from install stack / app config)
# -----------------------------------------------------------

variable "nuon_id" {
  description = "Nuon install identifier."
  type        = string
}

variable "region" {
  description = "GCP region for the GKE cluster."
  type        = string
}

variable "gcp_credentials_base64" {
  description = "GCP service account credentials JSON, base64 encoded."
  type        = string
  sensitive   = true
  default     = ""
}

variable "project_id" {
  description = "GCP project ID."
  type        = string
}

# -----------------------------------------------------------
# Cluster configuration
# -----------------------------------------------------------

variable "cluster_name" {
  description = "Name for the GKE cluster. Defaults to n-{nuon_id}."
  type        = string
  default     = ""
}

variable "enable_nap" {
  description = "Enable GKE Node Auto-Provisioning (NAP). When enabled, GKE can create new node pools automatically based on pending pod requirements."
  type        = string
  default     = "false"
}

variable "nap_max_cpu" {
  description = "Maximum total CPU cores across all NAP-created node pools."
  type        = number
  default     = 256
}

variable "nap_max_memory_gb" {
  description = "Maximum total memory (GiB) across all NAP-created node pools."
  type        = number
  default     = 1024
}

variable "node_machine_type" {
  description = "Machine type for the node pool. Use c4a family for ARM."
  type        = string
  default     = "c3-standard-8"
}

variable "node_initial_count" {
  description = "Initial node count per zone."
  type        = number
  default     = 1
}

variable "node_min_count" {
  description = "Minimum node count per zone for autoscaling."
  type        = number
  default     = 1
}

variable "node_max_count" {
  description = "Maximum node count per zone for autoscaling."
  type        = number
  default     = 6
}

variable "node_disk_size_gb" {
  description = "Boot disk size in GB."
  type        = number
  default     = 100
}

variable "node_disk_type" {
  description = "Boot disk type. Use hyperdisk-balanced for c4a ARM."
  type        = string
  default     = "pd-ssd"
}

variable "release_channel" {
  description = "GKE release channel. One of: RAPID, REGULAR, STABLE."
  type        = string
  default     = "REGULAR"
}

variable "maintenance_window_start" {
  description = "RFC 3339 UTC start of the first maintenance window, e.g. 2026-09-03T00:00:00Z. Its time of day is when each window opens; its date is the first date a window may open (and the day of month for FREQ=MONTHLY)."
  type        = string
  default     = ""
}

variable "maintenance_window_duration" {
  description = "Length of each maintenance window as a duration, e.g. 600h (the same value as gcloud's --maintenance-window-duration)."
  type        = string
  default     = ""
}

variable "maintenance_window_recurrence" {
  description = "RFC 5545 RRULE for the maintenance window, e.g. FREQ=MONTHLY. Empty leaves maintenance unrestricted."
  type        = string
  default     = ""
}

variable "deletion_protection" {
  description = "Whether to enable deletion protection on the cluster."
  type        = bool
  default     = false
}

variable "cluster_endpoint_public_access" {
  description = "Whether the GKE cluster API endpoint is publicly accessible."
  type        = bool
  default     = true
}

# -----------------------------------------------------------
# Networking (optional — empty = create new VPC)
# -----------------------------------------------------------

variable "network" {
  description = "Existing VPC network name or self_link. If empty, a new VPC is created."
  type        = string
  default     = ""
}

variable "subnetwork" {
  description = "Existing subnetwork name or self_link for GKE. If empty, a new subnet is created."
  type        = string
  default     = ""
}

variable "subnet_cidr" {
  description = "Primary CIDR for the GKE subnet (when creating a new VPC)."
  type        = string
  default     = "10.0.0.0/20"
}

variable "pods_cidr_range" {
  description = "Secondary CIDR range for pods."
  type        = string
  default     = "10.1.0.0/16"
}

variable "services_cidr_range" {
  description = "Secondary CIDR range for services."
  type        = string
  default     = "10.2.0.0/20"
}

# -----------------------------------------------------------
# DNS
# -----------------------------------------------------------

variable "enable_nuon_dns" {
  description = "Whether the cluster should use Nuon-provided DNS."
  type        = string
  default     = "false"
}

variable "public_root_domain" {
  description = "The public root domain."
  type        = string
  default     = ""
}

variable "internal_root_domain" {
  description = "The internal root domain."
  type        = string
  default     = ""
}

# -----------------------------------------------------------
# Namespaces
# -----------------------------------------------------------

variable "additional_namespaces" {
  description = "Extra namespaces to create. The nuon_id namespace is always created."
  type        = list(string)
  default     = []
}


# -----------------------------------------------------------
# Storage
# -----------------------------------------------------------

variable "enable_hyperdisk" {
  description = "Whether to create the hyperdisk-balanced StorageClass and VolumeAttributesClass tiers."
  type        = bool
  default     = false
}

variable "enable_datadog_collector" {
  description = "Whether to provision the dedicated Workload Identity SA for the standalone Datadog OTel collector. Driven by the datadog_collector_enabled install input; toggling it changes foundation IAM, so it takes effect on sandbox reprovision."
  type        = bool
  default     = false
}

# -----------------------------------------------------------
# Access control
# -----------------------------------------------------------

variable "master_authorized_networks" {
  description = "CIDR blocks authorized to access the GKE control plane."
  type = list(object({
    cidr_block   = string
    display_name = string
  }))
  default = []
}

# -----------------------------------------------------------
# Labels / tags
# -----------------------------------------------------------

variable "environment" {
  description = "Value of the environment label on the cluster and its node VMs."
  type        = string
  default     = "production"

  validation {
    condition     = can(regex("^[a-z0-9_-]{1,63}$", var.environment))
    error_message = "environment must be 1-63 lowercase letters, digits, underscores or dashes."
  }
}

variable "labels" {
  description = "Labels to apply to all resources."
  type        = map(string)
  default     = {}
}

variable "tags" {
  description = "Tags provided by Nuon for resource identification."
  type        = map(any)
  default     = {}
}

# -----------------------------------------------------------
# Compliance controls (Vanta SOC 2)
# -----------------------------------------------------------

variable "enable_flow_logs" {
  description = "Enable VPC flow logs on the GKE subnet. Only affects a subnet this module creates (network = \"\"). Off by default: the compliance controls apply to installs in Restate-owned projects, not to every install."
  type        = bool
  default     = false
}

variable "enable_cpu_alert" {
  description = "Create a project-wide alert policy for high compute instance CPU. Off by default: only installs in Restate-owned projects need it."
  type        = bool
  default     = false
}

variable "alert_notification_emails" {
  description = "Comma-separated email addresses notified by the CPU and Cloud IDS alert policies. Empty creates the policies without a notification channel."
  type        = string
  default     = ""
}

variable "alert_notification_channel_ids" {
  description = "Comma-separated IDs of existing Cloud Monitoring notification channels (for example a Slack channel, which needs OAuth in the console and so cannot be created here), notified by the CPU and Cloud IDS alert policies in addition to alert_notification_emails. Each entry is a full name (projects/P/notificationChannels/ID) or a bare ID in this project."
  type        = string
  default     = ""
}

variable "cpu_alert_threshold" {
  description = "Mean instance CPU utilization (0-1) above which the compute CPU alert fires."
  type        = number
  default     = 0.9
}

variable "enable_cloud_ids" {
  description = "Provision a Cloud IDS endpoint (plus private services access, packet mirroring of the GKE subnet, and a threat alert). Billed per endpoint-hour and per GB inspected, so it is a separate switch from the other controls, and off by default: enable it only for installs in Restate-owned projects, never for a customer's project."
  type        = bool
  default     = false
}

variable "cloud_ids_zone" {
  description = "Zone for the Cloud IDS endpoint. Empty picks the first available zone in the region."
  type        = string
  default     = ""
}

variable "cloud_ids_severity" {
  description = "Minimum threat severity the endpoint reports: INFORMATIONAL, LOW, MEDIUM, HIGH or CRITICAL."
  type        = string
  default     = "LOW"
}

variable "cloud_ids_psa_prefix_length" {
  description = "Prefix length of the private services access range allocated for Cloud IDS when the VPC has none."
  type        = number
  default     = 23
}

variable "cloud_ids_mirror_direction" {
  description = "Traffic direction mirrored to Cloud IDS: BOTH, INGRESS or EGRESS. Packet mirroring cannot filter by port, so direction, protocol and CIDR are the only levers on inspected (billed) volume. EGRESS-only would miss inbound attacks; prefer BOTH plus cloud_ids_mirror_cidr_ranges."
  type        = string
  default     = "BOTH"

  validation {
    condition     = contains(["BOTH", "INGRESS", "EGRESS"], var.cloud_ids_mirror_direction)
    error_message = "cloud_ids_mirror_direction must be BOTH, INGRESS or EGRESS."
  }
}

variable "cloud_ids_mirror_cidr_ranges" {
  description = "Comma-separated CIDR ranges. Mirror only packets whose remote end (source on ingress, destination on egress) falls in these ranges. Ranges can only be included, never excluded. Empty mirrors all traffic of the subnet, including pod-to-pod and node-to-node traffic. To skip the internal fabric, list everything except the VPC's own ranges. A packet mirroring policy holds at most 30 ranges times protocols, so a longer list is split across several policies."
  type        = string
  default     = ""
}

variable "cloud_ids_mirror_ip_protocols" {
  description = "Comma-separated IP protocols to mirror (tcp, udp, icmp, esp, ah, ipip, sctp). Empty mirrors all protocols."
  type        = string
  default     = ""

  validation {
    condition     = alltrue([for p in split(",", var.cloud_ids_mirror_ip_protocols) : trimspace(p) == "" || contains(["tcp", "udp", "icmp", "esp", "ah", "ipip", "sctp"], trimspace(p))])
    error_message = "cloud_ids_mirror_ip_protocols entries must be tcp, udp, icmp, esp, ah, ipip or sctp."
  }
}

variable "cloud_ids_alert_min_severity" {
  description = "Lowest Cloud IDS threat severity that triggers the threat alert: INFORMATIONAL, LOW, MEDIUM, HIGH or CRITICAL. Empty alerts on every threat the endpoint reports (see cloud_ids_severity). Threats below it are still logged."
  type        = string
  default     = ""

  validation {
    condition     = contains(["", "INFORMATIONAL", "LOW", "MEDIUM", "HIGH", "CRITICAL"], var.cloud_ids_alert_min_severity)
    error_message = "cloud_ids_alert_min_severity must be empty, INFORMATIONAL, LOW, MEDIUM, HIGH or CRITICAL."
  }
}

variable "cloud_ids_alert_ignored_inbound_ports" {
  description = "Comma-separated destination ports, such as the public ingress and tunnel ports, where Cloud IDS detections from outside private address space never trigger the threat alert. Internet scanners hit these ports all day, and the services behind them authenticate every request. Detections from private addresses (traffic from inside the VPC) on these ports, and from anywhere on other ports, still alert. Everything is still logged."
  type        = string
  default     = ""

  validation {
    condition     = alltrue([for p in split(",", var.cloud_ids_alert_ignored_inbound_ports) : can(regex("^[0-9]*$", trimspace(p)))])
    error_message = "cloud_ids_alert_ignored_inbound_ports entries must be numeric ports."
  }
}

variable "cloud_ids_alert_excluded_threat_ids" {
  description = "Comma-separated Cloud IDS threat IDs (the threat_id field of the threat log) that never trigger the threat alert, such as internet-wide exploit sprays against software the install doesn't run. They are still logged."
  type        = string
  default     = ""

  validation {
    condition     = alltrue([for t in split(",", var.cloud_ids_alert_excluded_threat_ids) : can(regex("^[0-9]*$", trimspace(t)))])
    error_message = "cloud_ids_alert_excluded_threat_ids entries must be numeric threat IDs."
  }
}

variable "enable_google_apis_psc" {
  description = "Reach Google APIs (googleapis.com, pkg.dev, gcr.io) through a Private Service Connect endpoint at google_apis_psc_address, with private DNS zones pointing those names at it. Keeps API traffic off Google's public addresses, and so out of Cloud IDS mirroring when the address is outside cloud_ids_mirror_cidr_ranges."
  type        = bool
  default     = false
}

variable "google_apis_psc_address" {
  description = "Internal IPv4 address for the Private Service Connect endpoint for Google APIs. Must be outside every subnet range of the VPC. Required when enable_google_apis_psc is true."
  type        = string
  default     = ""
}
